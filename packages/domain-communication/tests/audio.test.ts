/**
 * packages/domain-communication/tests/audio —— Task 19 单元测试：上传校验、保留策略与 24h 清理 handler。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AUDIO_RETENTION_HOURS,
  MAX_AUDIO_BYTES,
  MAX_SYNTHESIS_CHARS,
  assertValidAudioUpload,
  assertValidSynthesisText,
  audioDedupeKey,
  createAudioCleanupHandler,
  expiresAt,
  isExpired,
  requiresTranscriptConfirmation,
  textFallbackFor,
  type AppLocale,
  type AudioAssetPutInput,
  type AudioAssetRecord,
  type AudioAssetStorePort,
} from '../src/index.ts';
import { moduleDescription, moduleName } from '../src/index.ts';

class MemoryStore implements AudioAssetStorePort {
  readonly records: AudioAssetRecord[] = [];
  readonly blobs = new Map<string, Buffer>();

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
      createdAt: input.expiresAt,
      expiresAt: input.expiresAt,
      deletedAt: null,
    };
    this.records.push(record);
    this.blobs.set(record.id, input.data);
    return { ...record };
  }

  async findById(id: string): Promise<AudioAssetRecord | null> {
    return this.records.find((record) => record.id === id) ?? null;
  }

  async findBySha256(input: { sha256: string; locale: AppLocale; since: Date }): Promise<AudioAssetRecord | null> {
    return (
      this.records.find(
        (record) =>
          record.sha256 === input.sha256 &&
          record.locale === input.locale &&
          record.deletedAt === null &&
          record.createdAt.getTime() >= input.since.getTime(),
      ) ?? null
    );
  }

  async readData(record: AudioAssetRecord): Promise<Buffer | null> {
    return this.blobs.get(record.id) ?? null;
  }

  async updateTranscript(input: { id: string; text: string; confidence: number }): Promise<AudioAssetRecord> {
    const record = this.records.find((item) => item.id === input.id);
    if (!record) throw new Error('missing');
    record.transcript = input.text;
    record.confidence = input.confidence;
    return { ...record };
  }

  async listExpired(input: { now: Date }): Promise<AudioAssetRecord[]> {
    return this.records.filter(
      (record) => record.deletedAt === null && record.expiresAt.getTime() <= input.now.getTime(),
    );
  }

  async markDeleted(id: string, at: Date): Promise<void> {
    const record = this.records.find((item) => item.id === id);
    if (record) record.deletedAt = at;
  }
}

describe('@ktt/domain-communication scaffold', () => {
  it('exports module identity', () => {
    expect(moduleName).toBe('@ktt/domain-communication');
    expect(moduleDescription.length).toBeGreaterThan(0);
  });
});

describe('音频上传校验（§7.3）', () => {
  it('接受常见音频 MIME，拒绝其它类型', () => {
    expect(() => assertValidAudioUpload({ mimeType: 'audio/wav', byteLength: 100 })).not.toThrow();
    expect(() => assertValidAudioUpload({ mimeType: 'audio/webm;codecs=opus', byteLength: 100 })).not.toThrow();
    expect(() => assertValidAudioUpload({ mimeType: 'video/mp4', byteLength: 100 })).toThrowError();
  });

  it('拒绝空内容、超过 10MB 或超过 60 秒', () => {
    expect(() => assertValidAudioUpload({ mimeType: 'audio/wav', byteLength: 0 })).toThrowError();
    expect(() => assertValidAudioUpload({ mimeType: 'audio/wav', byteLength: MAX_AUDIO_BYTES + 1 })).toThrowError();
    expect(() =>
      assertValidAudioUpload({ mimeType: 'audio/wav', byteLength: 100, durationSeconds: 61 }),
    ).toThrowError();
  });

  it('合成文本限制 500 字符', () => {
    expect(() => assertValidSynthesisText('你好')).not.toThrow();
    expect(() => assertValidSynthesisText('x'.repeat(MAX_SYNTHESIS_CHARS + 1))).toThrowError();
    expect(() => assertValidSynthesisText('   ')).toThrowError();
  });
});

describe('保留策略（§2.4：最长 24 小时）', () => {
  it('按小时计算过期时间', () => {
    const created = new Date('2026-10-08T00:00:00.000Z');
    expect(expiresAt(created, DEFAULT_AUDIO_RETENTION_HOURS).toISOString()).toBe('2026-10-09T00:00:00.000Z');
    expect(isExpired({ createdAt: created, now: new Date('2026-10-09T00:00:00.000Z'), retentionHours: 24 })).toBe(true);
    expect(isExpired({ createdAt: created, now: new Date('2026-10-08T23:59:59.000Z'), retentionHours: 24 })).toBe(false);
  });

  it('边界：恰好 24 小时视为过期（<=）', () => {
    const created = new Date('2026-10-08T12:00:00.000Z');
    const exactly = new Date(created.getTime() + 24 * 60 * 60 * 1000);
    expect(isExpired({ createdAt: created, now: exactly, retentionHours: 24 })).toBe(true);
    expect(isExpired({ createdAt: created, now: new Date(exactly.getTime() - 1), retentionHours: 24 })).toBe(false);
  });

  it('边界：未来时间戳（时钟漂移，now 早于 createdAt）不判过期', () => {
    const clockSkewed = new Date('2026-10-08T00:00:00.000Z');
    const futureCreated = new Date('2026-10-08T01:00:00.000Z');
    expect(isExpired({ createdAt: futureCreated, now: clockSkewed, retentionHours: 24 })).toBe(false);
    expect(expiresAt(futureCreated, 24).getTime()).toBeGreaterThan(clockSkewed.getTime());
  });

  it('去重键 = SHA256 + locale', () => {
    expect(audioDedupeKey('abc', 'kk-KZ')).toBe('abc:kk-KZ');
  });

  it('低置信度需要转写确认（<85%）', () => {
    expect(requiresTranscriptConfirmation(0.9)).toBe(false);
    expect(requiresTranscriptConfirmation(0.84)).toBe(true);
  });

  it('三语文本兜底提示可用', () => {
    for (const locale of ['zh-CN', 'ru-RU', 'kk-KZ'] as const) {
      const fallback = textFallbackFor(locale);
      expect(fallback.notice.length).toBeGreaterThan(0);
      expect(fallback.shortcuts.length).toBeGreaterThan(0);
    }
  });
});

describe('24h 清理 handler（走 job_queue 的幂等 handler）', () => {
  it('只清理过期资产，重复执行幂等', async () => {
    const store = new MemoryStore();
    const now = new Date('2026-10-08T12:00:00.000Z');
    const clock = { now: () => now };
    await store.put({
      id: 'fresh',
      visitorId: 'v1',
      conversationId: null,
      locale: 'zh-CN',
      sha256: 'fresh',
      mimeType: 'audio/wav',
      durationSeconds: 3,
      data: Buffer.from('x'),
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    });
    await store.put({
      id: 'stale',
      visitorId: 'v1',
      conversationId: null,
      locale: 'zh-CN',
      sha256: 'stale',
      mimeType: 'audio/wav',
      durationSeconds: 3,
      data: Buffer.from('y'),
      expiresAt: new Date(now.getTime() - 60 * 60 * 1000),
    });

    const handler = createAudioCleanupHandler({ assets: store, clock, scope: 'memory:test' });
    const first = await handler.run();
    expect(first).toEqual({ scanned: 1, deleted: 1, orphansRemoved: 0 });
    const second = await handler.run();
    expect(second.deleted).toBe(0);
    expect((await store.findById('fresh'))?.deletedAt).toBeNull();
    expect((await store.findById('stale'))?.deletedAt?.toISOString()).toBe(now.toISOString());
  });

  it('索引损坏时显式失败：不静默按空库继续（审查 P1-6）', async () => {
    class CorruptedStore extends MemoryStore {
      override async listExpired(): Promise<AudioAssetRecord[]> {
        throw new Error('audio index corrupted');
      }
    }
    const failing: AudioAssetStorePort = new CorruptedStore();
    const handler = createAudioCleanupHandler({
      assets: failing,
      clock: { now: () => new Date('2026-10-08T12:00:00.000Z') },
      scope: 'memory:corrupted',
    });
    await expect(handler.run()).rejects.toThrowError(/audio index corrupted/);
  });
});
