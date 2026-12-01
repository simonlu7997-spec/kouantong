/**
 * @ktt/adapters / speech / audio-store —— 音频资产存储实现（Task 19 / §2.4）。
 *
 * ⚠️ 契约缺口登记：ARCH_SPEC §7.3 使用 audioAssetId，但 §6 DDL 未定义 audio_assets 表；
 * 为不改动冻结 Schema，Gate C 采用「进程内 + 文件系统」实现，24h 清理走 job_queue，
 * 不新增任何数据库表。真实供应商落地时若需持久化查询，应走架构评审补表。
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  AppLocale,
  AudioAssetPutInput,
  AudioAssetRecord,
  AudioAssetStorePort,
} from './types.ts';

const EXTENSIONS: Record<string, string> = {
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/ogg': '.ogg',
  'audio/webm': '.webm',
  'audio/amr': '.amr',
};

export function audioExtension(mimeType: string): string {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  return EXTENSIONS[normalized] ?? '.bin';
}

function clone(record: AudioAssetRecord): AudioAssetRecord {
  return { ...record };
}

/**
 * 音频索引不可用/损坏（审查 P1-6）：
 * 索引读取或解析失败**绝不**静默当作空库 —— 那会让过期清理误判并可能误删/漏删。
 * 抛出本错误并由消费者记录诊断，明确失败优于静默归零。
 */
export class AudioIndexCorruptedError extends Error {
  override readonly cause: unknown;
  readonly indexPath: string;
  readonly reason: string;

  constructor(indexPath: string, reason: string, options: { cause?: unknown } = {}) {
    super('音频索引不可用（' + indexPath + '）：' + reason);
    this.name = 'AudioIndexCorruptedError';
    this.indexPath = indexPath;
    this.reason = reason;
    this.cause = options.cause;
  }
}

/** 进程内实现：单元测试与评估夹具使用。 */
export class InMemoryAudioAssetStore implements AudioAssetStorePort {
  private readonly records = new Map<string, AudioAssetRecord>();
  private readonly blobs = new Map<string, Buffer>();

  async put(input: AudioAssetPutInput): Promise<AudioAssetRecord> {
    const record: AudioAssetRecord = {
      id: input.id,
      visitorId: input.visitorId,
      conversationId: input.conversationId,
      locale: input.locale,
      sha256: input.sha256,
      mimeType: input.mimeType,
      byteLength: input.data.byteLength,
      durationSeconds: input.durationSeconds,
      storagePath: 'memory://' + input.id,
      transcript: null,
      confidence: null,
      createdAt: new Date(input.expiresAt.getTime() - 24 * 60 * 60 * 1000),
      expiresAt: input.expiresAt,
      deletedAt: null,
    };
    this.records.set(record.id, record);
    this.blobs.set(record.id, Buffer.from(input.data));
    return clone(record);
  }

  async findById(id: string): Promise<AudioAssetRecord | null> {
    const record = this.records.get(id);
    return record ? clone(record) : null;
  }

  async findBySha256(input: {
    sha256: string;
    locale: AppLocale;
    since: Date;
  }): Promise<AudioAssetRecord | null> {
    for (const record of this.records.values()) {
      if (
        record.sha256 === input.sha256 &&
        record.locale === input.locale &&
        record.deletedAt === null &&
        record.createdAt.getTime() >= input.since.getTime()
      ) {
        return clone(record);
      }
    }
    return null;
  }

  async readData(record: AudioAssetRecord): Promise<Buffer | null> {
    const blob = this.blobs.get(record.id);
    return blob ? Buffer.from(blob) : null;
  }

  async updateTranscript(input: {
    id: string;
    text: string;
    confidence: number;
  }): Promise<AudioAssetRecord> {
    const record = this.records.get(input.id);
    if (!record) throw new Error('audio asset not found: ' + input.id);
    record.transcript = input.text;
    record.confidence = input.confidence;
    return clone(record);
  }

  async listExpired(input: { now: Date }): Promise<AudioAssetRecord[]> {
    return [...this.records.values()]
      .filter((record) => record.deletedAt === null && record.expiresAt.getTime() <= input.now.getTime())
      .map(clone);
  }

  async markDeleted(id: string, at: Date): Promise<void> {
    const record = this.records.get(id);
    if (!record) return;
    record.deletedAt = at;
    this.blobs.delete(id);
  }

  /** 进程内实现没有游离文件，恒为 0（保持 Port 语义一致）。 */
  async sweepOrphans(_now: Date): Promise<number> {
    void _now;
    for (const [id, record] of this.records) {
      if (record.deletedAt !== null) this.blobs.delete(id);
    }
    return 0;
  }
}

interface PersistedRecord {
  id: string;
  visitorId: string;
  conversationId: string | null;
  locale: AppLocale;
  sha256: string;
  mimeType: string;
  byteLength: number;
  durationSeconds: number | null;
  storagePath: string;
  transcript: string | null;
  confidence: number | null;
  createdAt: string;
  expiresAt: string;
  deletedAt: string | null;
}

interface PersistedIndex {
  version: 1;
  assets: PersistedRecord[];
}

/** 文件系统实现：Gate C 默认；索引文件 + 音频文件，均在项目目录内。 */
export class FileSystemAudioAssetStore implements AudioAssetStorePort {
  readonly rootDir: string;
  private loaded: PersistedIndex | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: { rootDir: string }) {
    this.rootDir = options.rootDir;
  }

  get indexFile(): string {
    return path.join(this.rootDir, 'index.json');
  }

  get dataDir(): string {
    return path.join(this.rootDir, 'data');
  }

  private serialize(record: AudioAssetRecord): PersistedRecord {
    return {
      ...record,
      createdAt: record.createdAt.toISOString(),
      expiresAt: record.expiresAt.toISOString(),
      deletedAt: record.deletedAt ? record.deletedAt.toISOString() : null,
    };
  }

  private deserialize(row: PersistedRecord): AudioAssetRecord {
    return {
      ...row,
      createdAt: new Date(row.createdAt),
      expiresAt: new Date(row.expiresAt),
      deletedAt: row.deletedAt ? new Date(row.deletedAt) : null,
    };
  }

  /**
   * 读取索引（审查 P1-6）：
   *  - 索引文件不存在（ENOENT）= 首次运行的合法空库；
   *  - 其它读取错误或 JSON/结构损坏 → 抛 AudioIndexCorruptedError，绝不静默归零。
   * 失败不缓存，下一次访问仍会显式失败，直到人工修复。
   */
  private async load(): Promise<PersistedIndex> {
    if (this.loaded) return this.loaded;
    let raw: string;
    try {
      raw = await readFile(this.indexFile, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.loaded = { version: 1, assets: [] };
        return this.loaded;
      }
      throw new AudioIndexCorruptedError(this.indexFile, '读取失败', { cause: error });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new AudioIndexCorruptedError(this.indexFile, 'JSON 解析失败', { cause: error });
    }
    const assets = (parsed as PersistedIndex | null)?.assets;
    if (!Array.isArray(assets)) {
      throw new AudioIndexCorruptedError(this.indexFile, '结构非法：assets 必须是数组');
    }
    this.loaded = { version: 1, assets };
    return this.loaded;
  }

  private async save(index: PersistedIndex): Promise<void> {
    await mkdir(this.rootDir, { recursive: true });
    const tmp = this.indexFile + '.tmp';
    await writeFile(tmp, JSON.stringify(index, null, 2), 'utf8');
    await rename(tmp, this.indexFile);
  }

  private mutate<T>(operation: (index: PersistedIndex) => Promise<T> | T): Promise<T> {
    const run = this.queue.then(async () => {
      const index = await this.load();
      const result = await operation(index);
      await this.save(index);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async put(input: AudioAssetPutInput): Promise<AudioAssetRecord> {
    const storagePath = path.join(this.dataDir, input.id + audioExtension(input.mimeType));
    await mkdir(this.dataDir, { recursive: true });
    await writeFile(storagePath, input.data);
    return this.mutate((index) => {
      const record: AudioAssetRecord = {
        id: input.id,
        visitorId: input.visitorId,
        conversationId: input.conversationId,
        locale: input.locale,
        sha256: input.sha256,
        mimeType: input.mimeType,
        byteLength: input.data.byteLength,
        durationSeconds: input.durationSeconds,
        storagePath,
        transcript: null,
        confidence: null,
        createdAt: new Date(),
        expiresAt: input.expiresAt,
        deletedAt: null,
      };
      index.assets.push(this.serialize(record));
      return clone(record);
    });
  }

  async findById(id: string): Promise<AudioAssetRecord | null> {
    const index = await this.load();
    const row = index.assets.find((asset) => asset.id === id);
    return row ? this.deserialize(row) : null;
  }

  async findBySha256(input: {
    sha256: string;
    locale: AppLocale;
    since: Date;
  }): Promise<AudioAssetRecord | null> {
    const index = await this.load();
    const row = [...index.assets]
      .reverse()
      .find(
        (asset) =>
          asset.sha256 === input.sha256 &&
          asset.locale === input.locale &&
          asset.deletedAt === null &&
          new Date(asset.createdAt).getTime() >= input.since.getTime(),
      );
    return row ? this.deserialize(row) : null;
  }

  async readData(record: AudioAssetRecord): Promise<Buffer | null> {
    try {
      return await readFile(record.storagePath);
    } catch {
      return null;
    }
  }

  async updateTranscript(input: {
    id: string;
    text: string;
    confidence: number;
  }): Promise<AudioAssetRecord> {
    return this.mutate((index) => {
      const row = index.assets.find((asset) => asset.id === input.id);
      if (!row) throw new Error('audio asset not found: ' + input.id);
      row.transcript = input.text;
      row.confidence = input.confidence;
      return this.deserialize(row);
    });
  }

  async listExpired(input: { now: Date }): Promise<AudioAssetRecord[]> {
    const index = await this.load();
    return index.assets
      .filter(
        (asset) =>
          asset.deletedAt === null && new Date(asset.expiresAt).getTime() <= input.now.getTime(),
      )
      .map((asset) => this.deserialize(asset));
  }

  async markDeleted(id: string, at: Date): Promise<void> {
    const storagePath = await this.mutate((index) => {
      const row = index.assets.find((asset) => asset.id === id);
      if (!row) return null;
      row.deletedAt = at.toISOString();
      return row.storagePath;
    });
    if (storagePath) {
      await rm(storagePath, { force: true });
    }
  }

  /**
   * 孤儿回收（审查 P1-6）：直接扫描 data/ 目录，删除
   *  - 索引中不存在的数据文件（put 写文件成功但索引未落盘的残留）；
   *  - 已标记删除但文件仍在的残留（删除中途崩溃）。
   * 索引不可用时向上抛错，绝不基于空索引误删。
   */
  async sweepOrphans(_now: Date): Promise<number> {
    void _now;
    const index = await this.load();
    const known = new Map(index.assets.map((asset) => [asset.id, asset.deletedAt]));
    let entries: string[];
    try {
      entries = await readdir(this.dataDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw new AudioIndexCorruptedError(this.dataDir, '读取音频目录失败', { cause: error });
    }
    let removed = 0;
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const id = name.replace(/\.[^.]+$/, '');
      const deletedAt = known.get(id);
      if (deletedAt === undefined || deletedAt !== null) {
        await rm(path.join(this.dataDir, name), { force: true });
        removed += 1;
      }
    }
    return removed;
  }
}
