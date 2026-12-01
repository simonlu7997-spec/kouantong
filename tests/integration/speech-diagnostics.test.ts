/**
 * 负例回归：语音降级/失败路径必须**可观测**（审查 P1-7）。
 *
 * 用可注入的诊断出口（SpeechDiagnosticsPort）驱动各失败路径，断言：
 *   1. ASR Provider 抛错 / 不可用 → 产出结构化诊断（阶段 + 既有错误码 + errorClass），且文本兜底仍生效；
 *   2. 回答生成抛错 / 会话未接线 → 产出 realtime.reply 诊断，且 KTT_2401 降级语义不变；
 *   3. 实时网关回答失败 → 诊断 + error 帧 + assistant.text 兜底三者在位；
 *   4. TTS 抛错 → 诊断 + browserSpeechFallback 不变；
 *   5. 未注入出口时默认写结构化 console（默认不得静默）。
 *
 * 关键：内部错误（程序 bug/DB）必须归类为 internal，不得伪装成供应商降级。
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SpeechRealtimeGatewayService,
  SynthesisService,
  TranscriptionService,
  systemClock,
  type AsrUpstreamEvents,
  type AudioAssetRecord,
  type AudioAssetStorePort,
  type RealtimeSpeechUpstreamPort,
  type ReplyGeneratorPort,
  type SpeechDiagnosticEvent,
  type SpeechDiagnosticsPort,
  type SpeechProviderPort,
} from '../../packages/domain-communication/src/index.ts';
import { createReplyGenerator } from '../../apps/api/src/bootstrap/communication.ts';

function makeRecorder(): { events: SpeechDiagnosticEvent[]; port: SpeechDiagnosticsPort } {
  const events: SpeechDiagnosticEvent[] = [];
  return { events, port: { record: (event) => events.push(event) } };
}

/** 最小内存音频资产库（避免依赖数据库）。 */
class MemoryAudioStore implements AudioAssetStorePort {
  private readonly records = new Map<string, AudioAssetRecord>();
  private readonly data = new Map<string, Buffer>();

  async put(input: Parameters<AudioAssetStorePort['put']>[0]): Promise<AudioAssetRecord> {
    const record: AudioAssetRecord = {
      id: input.id,
      visitorId: input.visitorId,
      conversationId: input.conversationId,
      locale: input.locale,
      sha256: input.sha256,
      mimeType: input.mimeType,
      byteLength: input.data.byteLength,
      durationSeconds: input.durationSeconds,
      storagePath: 'mem/' + input.id,
      transcript: null,
      confidence: null,
      createdAt: new Date(),
      expiresAt: input.expiresAt,
      deletedAt: null,
    };
    this.records.set(record.id, record);
    this.data.set(record.id, Buffer.from(input.data));
    return record;
  }

  async findById(id: string): Promise<AudioAssetRecord | null> {
    return this.records.get(id) ?? null;
  }

  async findBySha256(): Promise<AudioAssetRecord | null> {
    return null;
  }

  async readData(record: AudioAssetRecord): Promise<Buffer | null> {
    return this.data.get(record.id) ?? null;
  }

  async updateTranscript(input: { id: string; text: string; confidence: number }): Promise<AudioAssetRecord> {
    const current = this.records.get(input.id);
    if (!current) throw new Error('missing record ' + input.id);
    const updated: AudioAssetRecord = { ...current, transcript: input.text, confidence: input.confidence };
    this.records.set(input.id, updated);
    return updated;
  }

  async listExpired(): Promise<AudioAssetRecord[]> {
    return [];
  }

  async markDeleted(id: string, at: Date): Promise<void> {
    const current = this.records.get(id);
    if (current) this.records.set(id, { ...current, deletedAt: at });
  }
}

const throwingProvider: SpeechProviderPort = {
  providerName: 'dashscope',
  isAvailable: () => true,
  transcribe: async () => {
    throw new Error('asr upstream exploded');
  },
  synthesize: async () => {
    throw new Error('tts upstream exploded');
  },
};

const unavailableProvider: SpeechProviderPort = {
  providerName: 'none',
  isAvailable: () => false,
  transcribe: async () => ({ text: 'x', confidence: 1 }),
  synthesize: async () => ({ audio: Buffer.alloc(0), mimeType: 'audio/wav' }),
};

function transcribeInput() {
  return {
    visitorId: randomUUID(),
    conversationId: null,
    locale: 'zh-CN' as const,
    audio: Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]),
    mimeType: 'audio/wav',
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('P1-7 语音降级路径可观测', () => {
  it('ASR Provider 抛错 → 诊断(errorClass=internal) + 文本快捷短语兜底仍生效', async () => {
    const rec = makeRecorder();
    const service = new TranscriptionService({
      provider: throwingProvider,
      assets: new MemoryAudioStore(),
      clock: systemClock,
      ids: { next: () => randomUUID() },
      retentionHours: 24,
      diagnostics: rec.port,
    });

    const result = await service.transcribe(transcribeInput());

    expect(rec.events).toHaveLength(1);
    expect(rec.events[0]).toMatchObject({
      stage: 'transcription.asr',
      code: 'KTT_2601',
      errorClass: 'internal',
      provider: 'dashscope',
    });
    // 兜底仍生效：既有对外契约/错误码语义不变。
    expect(result.fallback).toMatchObject({ code: 'KTT_2601', mode: 'text_shortcuts', reason: 'asr_failed' });
    expect(result.fallback?.shortcuts.length ?? 0).toBeGreaterThan(0);
    expect(result.requiresConfirmation).toBe(true);
  });

  it('ASR Provider 不可用 → errorClass=provider_unavailable（与内部错误区分）', async () => {
    const rec = makeRecorder();
    const service = new TranscriptionService({
      provider: unavailableProvider,
      assets: new MemoryAudioStore(),
      clock: systemClock,
      ids: { next: () => randomUUID() },
      diagnostics: rec.port,
    });

    const result = await service.transcribe(transcribeInput());
    expect(rec.events[0]).toMatchObject({
      stage: 'transcription.asr',
      errorClass: 'provider_unavailable',
      reason: 'provider_unavailable',
    });
    expect(result.fallback?.code).toBe('KTT_2601');
  });

  it('TTS 抛错 → 诊断 + browserSpeechFallback 语义不变', async () => {
    const rec = makeRecorder();
    const service = new SynthesisService({ provider: throwingProvider, clock: systemClock, diagnostics: rec.port });
    const result = await service.synthesize({ locale: 'zh-CN', text: '你好' });

    expect(rec.events[0]).toMatchObject({ stage: 'realtime.tts', code: 'KTT_2601', errorClass: 'internal' });
    expect(result.browserSpeechFallback).toBe(true);
    expect(result.fallbackCode).toBe('KTT_2601');
  });

  it('实时回答生成抛错 → realtime.reply 诊断 + 兜底文案（KTT_2401 语义不变）', async () => {
    const rec = makeRecorder();
    const failingConversation = {
      service: {
        startConversation: async () => {
          throw new Error('db down');
        },
      },
      messages: { listByConversation: async () => [] },
    } as unknown as Parameters<typeof createReplyGenerator>[0];

    const replies = createReplyGenerator(failingConversation, rec.port);
    const reply = await replies.reply({ visitorId: randomUUID(), locale: 'zh-CN', text: '你好' });

    expect(rec.events[0]).toMatchObject({
      stage: 'realtime.reply',
      code: 'KTT_2401',
      errorClass: 'internal',
    });
    expect(reply.fallback).toBe(true);
    expect(reply.text.length).toBeGreaterThan(0);
    expect(reply.structured).toBeUndefined();
  });

  it('会话未接线（conversation=undefined）→ 诊断而非静默', async () => {
    const rec = makeRecorder();
    const replies = createReplyGenerator(undefined, rec.port);
    const reply = await replies.reply({ visitorId: randomUUID(), locale: 'ru-RU', text: 'привет' });

    expect(rec.events[0]).toMatchObject({
      stage: 'realtime.reply',
      code: 'KTT_2401',
      errorClass: 'provider_unavailable',
      reason: 'conversation_not_wired',
    });
    expect(reply.fallback).toBe(true);
  });

  it('实时网关回答失败 → 诊断 + error 帧 + assistant.text 兜底三者在位', async () => {
    const rec = makeRecorder();
    let upstreamEvents: AsrUpstreamEvents | null = null;
    const upstream: RealtimeSpeechUpstreamPort = {
      providerName: 'stub',
      isAvailable: () => true,
      openAsrSession: async (input) => {
        upstreamEvents = input.events;
        return { appendAudio: () => undefined, finish: async () => undefined, abort: () => undefined };
      },
      openTtsSession: async () => {
        throw new Error('tts not used');
      },
    };
    const sent: Array<Record<string, unknown>> = [];
    const client = {
      sendText: (event: Record<string, unknown>) => {
        sent.push(event);
      },
      sendBinary: () => undefined,
      close: () => undefined,
    };
    const replies: ReplyGeneratorPort = {
      reply: async () => {
        throw new Error('llm exploded');
      },
    };
    const gateway = new SpeechRealtimeGatewayService({
      upstream,
      replies,
      clock: systemClock,
      ids: { next: () => randomUUID() },
      sessionTtlSeconds: 30,
      diagnostics: rec.port,
    });

    const session = await gateway.openSession({
      visitorId: randomUUID(),
      client,
      start: {
        event: 'speech.start',
        requestId: 'req-diag',
        locale: 'zh-CN',
        audio: { encoding: 'pcm_s16le', sampleRateHz: 16000, bitsPerSample: 16, channels: 1 },
        tts: { enabled: false },
      },
    });
    upstreamEvents?.onFinal('你好', ['zh-CN']);
    await session.end('user_stop');

    expect(rec.events.some((e) => e.stage === 'realtime.reply' && e.code === 'KTT_2401')).toBe(true);
    const errorEvent = sent.find((e) => e.event === 'error');
    expect(errorEvent).toMatchObject({ error: { code: 'KTT_2401' } });
    const assistant = sent.find((e) => e.event === 'assistant.text');
    expect(assistant).toMatchObject({ fallback: true });
    expect(String(assistant?.text ?? '').length).toBeGreaterThan(0);
  });

  it('未注入出口时默认写结构化 console（默认出口不得静默）', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const service = new TranscriptionService({
      provider: throwingProvider,
      assets: new MemoryAudioStore(),
      clock: systemClock,
      ids: { next: () => randomUUID() },
    });
    await service.transcribe(transcribeInput());
    expect(spy).toHaveBeenCalled();
    const logged = spy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('[ktt:speech]');
    expect(logged).toContain('transcription.asr');
  });
});
