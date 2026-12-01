/**
 * 集成测试：语音上传、ASR/TTS Provider、24h 清理与文本兜底（ARCH_SPEC Task 19 / §2.4 / §7.3 / §8 / §10.4）。
 *
 * 覆盖：
 *  - 上传格式/大小校验（KTT_1000）；
 *  - stub Provider 转写 + SHA256+locale 24h 去重；
 *  - ASR 失败/不可用 → 文本快捷短语兜底（KTT_2601，不抛错）；
 *  - TTS 合成 + 请求哈希缓存；Provider 失败 → browserSpeechFallback；
 *  - 音频 24h 清理（走 job_queue，幂等）；
 *  - 音频归属越权拒绝（KTT_1002）。
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { JobWorker } from '../../packages/jobs/src/index.ts';
import {
  FileSystemAudioAssetStore,
  StubSpeechProvider,
  createSpeechProvider,
} from '../../packages/adapters/src/index.ts';
import {
  MAX_AUDIO_BYTES,
  SynthesisService,
  TranscriptionService,
  audioCleanupJobType,
  createAudioCleanupHandler,
  scheduleAudioCleanup,
} from '../../packages/domain-communication/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
const PROJECT_ROOT = path.resolve(import.meta.dirname, '../..');

let context: DbContext;
let repositories: Repositories;
let storageDir: string;
let store: FileSystemAudioAssetStore;
let provider: StubSpeechProvider;
let transcription: TranscriptionService;
let synthesis: SynthesisService;

const clock = {
  current: new Date(),
  now(): Date {
    return new Date(this.current);
  },
  advanceMs(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  },
};

const ids = { next: () => randomUUID() };

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-speech' });
  repositories = createRepositories(context.db);
  // 合规：临时音频目录放在项目内 artifacts/（不写项目外），测试结束即删除。
  storageDir = await mkdtemp(path.join(PROJECT_ROOT, 'artifacts', 'test-audio-'));
  store = new FileSystemAudioAssetStore({ rootDir: storageDir });
  provider = new StubSpeechProvider();
  transcription = new TranscriptionService({ provider, assets: store, clock, ids, retentionHours: 24 });
  synthesis = new SynthesisService({ provider, clock, retentionHours: 24 });
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  await context.pool.query('DELETE FROM job_queue WHERE job_type = $1', [audioCleanupJobType(storageDir)]);
  await context.close();
  await rm(storageDir, { recursive: true, force: true });
});

describe('音频上传校验（§7.3）', () => {
  it('拒绝非音频 MIME 与超过 10MB 的音频', async () => {
    await expect(
      transcription.transcribe({
        visitorId: randomUUID(),
        locale: 'zh-CN',
        audio: randomBytes(64),
        mimeType: 'text/plain',
      }),
    ).rejects.toMatchObject({ code: 'KTT_1000' });
    await expect(
      transcription.transcribe({
        visitorId: randomUUID(),
        locale: 'zh-CN',
        audio: Buffer.alloc(MAX_AUDIO_BYTES + 1),
        mimeType: 'audio/wav',
      }),
    ).rejects.toMatchObject({ code: 'KTT_1000' });
  });

  it('拒绝超过 60 秒的音频', async () => {
    await expect(
      transcription.transcribe({
        visitorId: randomUUID(),
        locale: 'zh-CN',
        audio: randomBytes(1024),
        mimeType: 'audio/wav',
        durationSeconds: 61,
      }),
    ).rejects.toMatchObject({ code: 'KTT_1000' });
  });
});

describe('ASR 与 24h 去重', () => {
  it('转写成功并返回 audioAssetId 与置信度', async () => {
    provider.setTranscript('找宾馆 2026-10-10', 0.93);
    const visitorId = randomUUID();
    const result = await transcription.transcribe({
      visitorId,
      locale: 'zh-CN',
      audio: randomBytes(2048),
      mimeType: 'audio/wav',
    });
    expect(result.text).toBe('找宾馆 2026-10-10');
    expect(result.confidence).toBe(0.93);
    expect(result.deduped).toBe(false);
    expect(result.fallback).toBeNull();
    const record = await store.findById(result.audioAssetId);
    expect(record?.visitorId).toBe(visitorId);
    expect(record?.expiresAt.getTime()).toBeGreaterThan(clock.now().getTime());
  });

  it('相同 SHA256+locale 在 24h 内去重且不重复调用 Provider', async () => {
    const audio = randomBytes(4096);
    const visitorId = randomUUID();
    const first = await transcription.transcribe({ visitorId, locale: 'ru-RU', audio, mimeType: 'audio/wav' });
    const callsBefore = provider.transcribeCalls.length;
    const second = await transcription.transcribe({ visitorId, locale: 'ru-RU', audio, mimeType: 'audio/wav' });
    expect(second.deduped).toBe(true);
    expect(second.audioAssetId).toBe(first.audioAssetId);
    expect(provider.transcribeCalls.length).toBe(callsBefore);
  });

  it('ASR 失败时返回文本/快捷短语兜底，不抛错（KTT_2601）', async () => {
    provider.failTranscribe(1);
    const result = await transcription.transcribe({
      visitorId: randomUUID(),
      locale: 'kk-KZ',
      audio: randomBytes(1024),
      mimeType: 'audio/wav',
    });
    expect(result.text).toBe('');
    expect(result.fallback?.code).toBe('KTT_2601');
    expect(result.fallback?.mode).toBe('text_shortcuts');
    expect(result.fallback?.shortcuts.length).toBeGreaterThan(0);
    expect(result.requiresConfirmation).toBe(true);
  });

  it('Provider 不可用时同样走文本兜底', async () => {
    provider.setAvailable(false);
    const result = await transcription.transcribe({
      visitorId: randomUUID(),
      locale: 'zh-CN',
      audio: randomBytes(1024),
      mimeType: 'audio/wav',
    });
    expect(result.fallback?.code).toBe('KTT_2601');
    provider.setAvailable(true);
  });

  it('低置信度转写要求先确认转写文本（§8）', async () => {
    provider.setTranscript('отель', 0.6);
    const result = await transcription.transcribe({
      visitorId: randomUUID(),
      locale: 'ru-RU',
      audio: randomBytes(1024),
      mimeType: 'audio/wav',
    });
    expect(result.requiresConfirmation).toBe(true);
  });

  it('拒绝访问他人的音频（KTT_1002）', async () => {
    provider.setTranscript('你好', 0.9);
    const owner = randomUUID();
    const created = await transcription.transcribe({
      visitorId: owner,
      locale: 'zh-CN',
      audio: randomBytes(1024),
      mimeType: 'audio/wav',
    });
    await expect(transcription.getOwned(created.audioAssetId, randomUUID())).rejects.toMatchObject({
      code: 'KTT_1002',
    });
    await expect(transcription.getOwned(created.audioAssetId, owner)).resolves.toMatchObject({
      id: created.audioAssetId,
    });
  });
});

describe('TTS 合成与缓存（§7.3）', () => {
  it('合成 WAV 并按请求哈希缓存 24h', async () => {
    const first = await synthesis.synthesize({ locale: 'zh-CN', text: '欢迎来到口岸' });
    expect(first.browserSpeechFallback).toBe(false);
    expect(first.mimeType).toBe('audio/wav');
    expect((first.audio?.byteLength ?? 0)).toBeGreaterThan(44);
    const before = provider.synthesizeCalls.length;
    const second = await synthesis.synthesize({ locale: 'zh-CN', text: '欢迎来到口岸' });
    expect(second.cached).toBe(true);
    expect(provider.synthesizeCalls.length).toBe(before);
  });

  it('超过 500 字符拒绝；Provider 失败时返回 browserSpeechFallback', async () => {
    await expect(
      synthesis.synthesize({ locale: 'zh-CN', text: 'x'.repeat(501) }),
    ).rejects.toMatchObject({ code: 'KTT_1000' });
    provider.failSynthesize(1);
    const fallback = await synthesis.synthesize({ locale: 'zh-CN', text: '另一段文本' });
    expect(fallback.browserSpeechFallback).toBe(true);
    expect(fallback.fallbackCode).toBe('KTT_2601');
  });
});

describe('音频 24h 清理（走 job_queue）', () => {
  it('过期资产被清理，文件删除且去重不再命中', async () => {
    const audio = randomBytes(2048);
    const visitorId = randomUUID();
    const created = await transcription.transcribe({ visitorId, locale: 'zh-CN', audio, mimeType: 'audio/wav' });
    const record = await store.findById(created.audioAssetId);
    expect(record).not.toBeNull();
    const filePath = record?.storagePath ?? '';
    await expect(stat(filePath)).resolves.toBeTruthy();

    const handler = createAudioCleanupHandler({ assets: store, clock, scope: store.rootDir });
    const worker = new JobWorker({
      queue: repositories.jobs,
      workerId: 'it19-worker',
      handlers: { [handler.jobType]: handler },
      clock,
    });

    clock.advanceMs(25 * 60 * 60 * 1000);
    await scheduleAudioCleanup(repositories.jobs, store.rootDir, clock.now());
    const summary = await worker.runOnce(10);
    expect(summary.claimed).toBeGreaterThanOrEqual(1);
    expect(summary.succeeded).toBeGreaterThanOrEqual(1);

    const after = await store.findById(created.audioAssetId);
    expect(after?.deletedAt).not.toBeNull();
    await expect(stat(filePath)).rejects.toBeTruthy();

    const deduped = await store.findBySha256({
      sha256: record?.sha256 ?? '',
      locale: 'zh-CN',
      since: new Date(clock.now().getTime() - 24 * 60 * 60 * 1000),
    });
    expect(deduped).toBeNull();
  });

  it('周期清理任务按 dedupeKey 去重（活跃任务不重复入队）', async () => {
    await context.pool.query('DELETE FROM job_queue WHERE job_type = $1', [audioCleanupJobType(store.rootDir)]);
    const first = await scheduleAudioCleanup(repositories.jobs, store.rootDir, clock.now());
    const second = await scheduleAudioCleanup(repositories.jobs, store.rootDir, clock.now());
    expect(second).toBe(first);
  });
});

describe('语音 Provider 选择（环境变量）', () => {
  it('stub / none 模式行为符合契约，real 缺配置直接报错', () => {
    expect(createSpeechProvider({ mode: 'stub' }).available).toBe(true);
    expect(createSpeechProvider({ mode: 'none' }).available).toBe(false);
    expect(() => createSpeechProvider({ mode: 'real' })).toThrowError(
      expect.objectContaining({ code: 'SPEECH_CONFIG_INVALID' }),
    );
    expect(() => createSpeechProvider({ mode: 'real', baseUrl: 'https://speech.example.com' })).toThrowError(
      expect.objectContaining({ code: 'SPEECH_CONFIG_INVALID' }),
    );
    const real = createSpeechProvider({
      mode: 'real',
      baseUrl: 'https://speech.example.com',
      asrKey: 'k1',
      ttsKey: 'k2',
    });
    expect(real.available).toBe(true);
  });
});
