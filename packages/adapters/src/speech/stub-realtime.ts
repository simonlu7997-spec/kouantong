/**
 * @ktt/adapters / speech / stub-realtime —— 可插拔本地实时语音上游（Task 25；保留 stub 开关）。
 *
 * 与 DashScopeRealtimeSpeechUpstream 同契约（RealtimeSpeechUpstreamPort），用于：
 *  - SPEECH_PROVIDER=stub 的本地开发与演示（无需外部付费 API）；
 *  - 集成测试中以真实事件序列驱动网关（也可在测试内注入更细粒度的假上游）。
 * 不产生任何网络调用。
 */
import {
  RealtimeUpstreamError,
  type AsrUpstreamEvents,
  type AsrUpstreamSession,
  type RealtimeSpeechUpstreamPort,
  type TtsUpstreamSession,
} from '@ktt/domain-communication';
import type { SpeechLocale } from '@ktt/contracts';
import { buildSilentWav } from './stub-provider.ts';

export const STUB_TTS_SAMPLE_RATE_HZ = 24000;
const STUB_CHUNK_BYTES = 2400;

class StubAsrSession implements AsrUpstreamSession {
  private readonly events: AsrUpstreamEvents;
  private readonly transcript: string;
  private emittedPartial = false;
  private aborted = false;
  private finished = false;

  constructor(events: AsrUpstreamEvents, transcript: string) {
    this.events = events;
    this.transcript = transcript;
  }

  appendAudio(pcm: Buffer): void {
    if (this.aborted || this.finished) return;
    if (pcm.byteLength === 0) return;
    if (!this.emittedPartial) {
      this.emittedPartial = true;
      this.events.onPartial(this.transcript.slice(0, 2), ['zh-CN']);
    }
  }

  finish(): Promise<void> {
    if (this.aborted || this.finished) return Promise.resolve();
    this.finished = true;
    this.events.onFinal(this.transcript, ['zh-CN'], 0.95);
    return Promise.resolve();
  }

  abort(): void {
    this.aborted = true;
  }
}

class StubTtsSession implements TtsUpstreamSession {
  readonly encoding = 'pcm_s16le';
  readonly sampleRateHz = STUB_TTS_SAMPLE_RATE_HZ;
  readonly channels = 1;
  private aborted = false;

  synthesize(_text: string, onAudio: (chunk: Buffer) => void): Promise<{ durationMs?: number }> {
    if (this.aborted) {
      return Promise.reject(new RealtimeUpstreamError('KTT_2604', '语音合成已中止', { retryable: true }));
    }
    const silence = Buffer.alloc(STUB_CHUNK_BYTES);
    onAudio(silence);
    onAudio(silence);
    return Promise.resolve({ durationMs: Math.round((STUB_CHUNK_BYTES * 2 / (STUB_TTS_SAMPLE_RATE_HZ * 2)) * 1000) });
  }

  abort(): void {
    this.aborted = true;
  }
}

export interface StubRealtimeOptions {
  /** 每次会话返回的固定转写文本。 */
  transcript?: string;
}

export class StubRealtimeSpeechUpstream implements RealtimeSpeechUpstreamPort {
  readonly providerName = 'stub' as const;
  private readonly transcript: string;

  constructor(options: StubRealtimeOptions = {}) {
    this.transcript = options.transcript ?? '找宾馆 十月十号入住两个人';
  }

  isAvailable(): boolean {
    return true;
  }

  async openAsrSession(input: {
    locale: SpeechLocale | 'auto';
    conversationId?: string | null;
    events: AsrUpstreamEvents;
  }): Promise<AsrUpstreamSession> {
    return new StubAsrSession(input.events, this.transcript);
  }

  async openTtsSession(_input: { locale: SpeechLocale; voice?: string }): Promise<TtsUpstreamSession> {
    return new StubTtsSession();
  }
}

/** none 模式：显式不可用，openSession 由网关转为 KTT_2601（文本兜底），不伪造已接通。 */
export class DisabledRealtimeSpeechUpstream implements RealtimeSpeechUpstreamPort {
  readonly providerName = 'stub' as const;

  isAvailable(): boolean {
    return false;
  }

  async openAsrSession(_input: {
    locale: SpeechLocale | 'auto';
    conversationId?: string | null;
    events: AsrUpstreamEvents;
  }): Promise<AsrUpstreamSession> {
    throw new RealtimeUpstreamError('KTT_2601', '语音服务不可用，请改用文字', {
      fatal: true,
      retryable: false,
    });
  }

  async openTtsSession(_input: { locale: SpeechLocale; voice?: string }): Promise<TtsUpstreamSession> {
    throw new RealtimeUpstreamError('KTT_2601', '语音服务不可用，请改用文字', {
      fatal: true,
      retryable: false,
    });
  }
}

export { buildSilentWav };
