/**
 * @ktt/adapters / speech / dashscope-realtime —— DashScope Qwen3.5-LiveTranslate 实时 ASR + 云端三语 TTS（Task 25）。
 *
 * ⚠️ 本文件是**唯一**允许出现 DashScope WebSocket 协议细节的地方（ARCH_SPEC §4.1 #14 传输边界）。
 *
 * 协议经真实上游实测确认（2026-10-08，原始输出见 logs/task-<ts>.log）：
 *  - ASR 端点 : wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3.5-livetranslate-flash-realtime
 *    鉴权     : Authorization: Bearer <key>（+ OpenAI-Beta: realtime=v1）
 *    客户端事件: session.update / input_audio_buffer.append{audio:b64} / input_audio_buffer.commit / session.finish
 *    服务端事件: session.created|updated、conversation.item.input_audio_transcription.text|completed（源语转写）、
 *               input_audio_buffer.committed、error、session.finished
 *  - TTS 端点 : wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-tts-flash-realtime
 *    客户端事件: session.update{mode:'commit',response_format:'pcm',sample_rate:24000,voice} /
 *               input_text_buffer.append{text} / input_text_buffer.commit / session.finish
 *    服务端事件: session.created|updated、response.audio.delta{delta:b64 PCM}、response.done、session.finished
 *
 * real/dashscope 缺配置时**构造即抛** SPEECH_CONFIG_INVALID，绝不伪造「已接通」。
 */
import WebSocket from 'ws';
import { mapDetectedLocale, type SpeechLocale } from '@ktt/contracts';
import {
  RealtimeUpstreamError,
  type AsrUpstreamEvents,
  type AsrUpstreamSession,
  type RealtimeSpeechUpstreamPort,
  type TtsUpstreamSession,
} from '@ktt/domain-communication';
import { SpeechProviderError } from './errors.ts';

export const DASHSCOPE_REALTIME_BASE = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime';
export const DASHSCOPE_DEFAULT_REALTIME_MODEL = 'qwen3.5-livetranslate-flash-realtime';
export const DASHSCOPE_DEFAULT_ASR_MODEL = 'qwen3-asr-flash-realtime';
export const DASHSCOPE_DEFAULT_TTS_MODEL = 'qwen3-tts-flash-realtime';
/** 实时 TTS 仅接受 24000Hz（实测：16000 会被拒绝）。 */
export const DASHSCOPE_TTS_SAMPLE_RATE_HZ = 24000;

/**
 * 允许 DASHSCOPE_WS_URL 指向经典 inference 端点（历史配置）：统一归一化到 realtime 端点。
 */
export function normalizeRealtimeBase(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (trimmed.length === 0) return DASHSCOPE_REALTIME_BASE;
  if (trimmed.includes('/api-ws/v1/inference')) {
    return trimmed.replace('/api-ws/v1/inference', '/api-ws/v1/realtime');
  }
  return trimmed;
}

export interface DashScopeRealtimeOptions {
  apiKey: string;
  wsBaseUrl?: string | null;
  realtimeModel?: string | null;
  asrModel?: string | null;
  ttsModel?: string | null;
  connectTimeoutMs?: number;
  finishTimeoutMs?: number;
  ttsTimeoutMs?: number;
}

interface ResolvedOptions {
  apiKey: string;
  wsBaseUrl: string;
  realtimeModel: string;
  asrModel: string;
  ttsModel: string;
  connectTimeoutMs: number;
  finishTimeoutMs: number;
  ttsTimeoutMs: number;
}

function resolveOptions(options: DashScopeRealtimeOptions): ResolvedOptions {
  if (!options.apiKey || options.apiKey.trim().length === 0) {
    throw new SpeechProviderError(
      'SPEECH_CONFIG_INVALID',
      'SPEECH_PROVIDER=dashscope 但缺少必需配置：DASHSCOPE_API_KEY',
      { missing: ['DASHSCOPE_API_KEY'] },
    );
  }
  return {
    apiKey: options.apiKey.trim(),
    wsBaseUrl: normalizeRealtimeBase(options.wsBaseUrl ?? DASHSCOPE_REALTIME_BASE),
    realtimeModel: options.realtimeModel?.trim() || DASHSCOPE_DEFAULT_REALTIME_MODEL,
    asrModel: options.asrModel?.trim() || DASHSCOPE_DEFAULT_ASR_MODEL,
    ttsModel: options.ttsModel?.trim() || DASHSCOPE_DEFAULT_TTS_MODEL,
    connectTimeoutMs: options.connectTimeoutMs ?? 10_000,
    finishTimeoutMs: options.finishTimeoutMs ?? 15_000,
    ttsTimeoutMs: options.ttsTimeoutMs ?? 30_000,
  };
}

function wsUrl(base: string, model: string): string {
  return base + '?model=' + encodeURIComponent(model);
}

function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]);
  return Buffer.from(String(data), 'utf8');
}

interface UpstreamEnvelope {
  type?: string;
  [key: string]: unknown;
}

/** 源语转写部分结果：上游把已确认文本放在 text，未确认的放在 stash。 */
export function asrPartialText(event: UpstreamEnvelope): string {
  const committed = typeof event.text === 'string' ? event.text : '';
  const stash = typeof event.stash === 'string' ? event.stash : '';
  return (committed + stash).trim();
}

export function asrFinalText(event: UpstreamEnvelope): string {
  return typeof event.transcript === 'string' ? event.transcript.trim() : '';
}

function localesOf(event: UpstreamEnvelope): SpeechLocale[] {
  const code = typeof event.language === 'string' ? event.language : null;
  const mapped = mapDetectedLocale(code);
  return mapped ? [mapped] : [];
}

class DashScopeAsrSession implements AsrUpstreamSession {
  private readonly ws: WebSocket;
  private readonly events: AsrUpstreamEvents;
  private readonly finishTimeoutMs: number;
  private aborted = false;
  private finished = false;
  private resolveFinish: (() => void) | null = null;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(ws: WebSocket, events: AsrUpstreamEvents, finishTimeoutMs: number) {
    this.ws = ws;
    this.events = events;
    this.finishTimeoutMs = finishTimeoutMs;
    ws.on('message', (data) => this.onMessage(data));
    ws.on('error', (error) => {
      if (this.aborted) return;
      this.events.onError(
        new RealtimeUpstreamError('KTT_2604', '上游实时流中断，请改用文字或重试', {
          fatal: true,
          retryable: true,
          details: { reason: error instanceof Error ? error.message : String(error) },
        }),
      );
    });
    ws.on('close', (code) => {
      if (this.aborted || this.finished) return;
      this.events.onClose('upstream_closed:' + String(code));
    });
  }

  private onMessage(data: unknown): void {
    let event: UpstreamEnvelope;
    try {
      event = JSON.parse(toBuffer(data).toString('utf8')) as UpstreamEnvelope;
    } catch {
      return;
    }
    switch (event.type) {
      case 'conversation.item.input_audio_transcription.text': {
        const text = asrPartialText(event);
        if (text.length > 0) this.events.onPartial(text, localesOf(event));
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        this.events.onFinal(asrFinalText(event), localesOf(event));
        this.settleFinish();
        break;
      }
      case 'session.finished': {
        this.settleFinish();
        break;
      }
      case 'error': {
        const node = (event.error ?? {}) as { code?: unknown; message?: unknown };
        this.events.onError(
          new RealtimeUpstreamError('KTT_2601', '语音服务不可用，请改用文字', {
            fatal: true,
            retryable: false,
            details: {
              upstreamCode: typeof node.code === 'string' ? node.code : 'unknown',
              upstreamMessage: typeof node.message === 'string' ? node.message : '',
            },
          }),
        );
        break;
      }
      default:
        break;
    }
  }

  private settleFinish(): void {
    this.finished = true;
    if (this.finishTimer) {
      clearTimeout(this.finishTimer);
      this.finishTimer = null;
    }
    const resolve = this.resolveFinish;
    this.resolveFinish = null;
    resolve?.();
  }

  appendAudio(pcm: Buffer): void {
    if (this.aborted || this.finished) return;
    if (this.ws.readyState !== WebSocket.OPEN) {
      throw new RealtimeUpstreamError('KTT_2604', '上游实时流未就绪', { fatal: true, retryable: true });
    }
    this.ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') }));
  }

  finish(): Promise<void> {
    if (this.finished || this.aborted) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      this.resolveFinish = resolve;
      this.finishTimer = setTimeout(() => {
        if (this.aborted) {
          resolve();
          return;
        }
        reject(
          new RealtimeUpstreamError('KTT_2604', '上游实时流中断，请改用文字或重试', {
            fatal: true,
            retryable: true,
            details: { timeoutMs: this.finishTimeoutMs },
          }),
        );
      }, this.finishTimeoutMs);
      if (this.finishTimer.unref) this.finishTimer.unref();
      try {
        this.ws.send(JSON.stringify({ type: 'session.finish' }));
      } catch (error) {
        reject(error);
      }
    });
  }

  abort(): void {
    if (this.aborted) return;
    this.aborted = true;
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.finishTimer = null;
    this.resolveFinish?.();
    this.resolveFinish = null;
    try {
      this.ws.close(1000, 'aborted');
    } catch {
      /* ignore */
    }
    try {
      this.ws.terminate();
    } catch {
      /* ignore */
    }
  }
}

class DashScopeTtsSession implements TtsUpstreamSession {
  readonly encoding = 'pcm_s16le';
  readonly sampleRateHz = DASHSCOPE_TTS_SAMPLE_RATE_HZ;
  readonly channels = 1;
  private readonly ws: WebSocket;
  private readonly timeoutMs: number;
  private aborted = false;

  constructor(ws: WebSocket, timeoutMs: number) {
    this.ws = ws;
    this.timeoutMs = timeoutMs;
  }

  synthesize(text: string, onAudio: (chunk: Buffer) => void): Promise<{ durationMs?: number }> {
    return new Promise<{ durationMs?: number }>((resolve, reject) => {
      if (this.aborted) {
        reject(new RealtimeUpstreamError('KTT_2604', '语音合成已中止', { fatal: false, retryable: true }));
        return;
      }
      let bytes = 0;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(
          new RealtimeUpstreamError('KTT_2604', 'TTS 音频回推超时，请改用文字', {
            fatal: false,
            retryable: true,
            details: { timeoutMs: this.timeoutMs },
          }),
        );
      }, this.timeoutMs);
      if (timer.unref) timer.unref();

      const done = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const durationMs = Math.round((bytes / (DASHSCOPE_TTS_SAMPLE_RATE_HZ * 2)) * 1000);
        resolve({ durationMs });
      };

      this.ws.on('message', (data) => {
        let event: UpstreamEnvelope;
        try {
          event = JSON.parse(toBuffer(data).toString('utf8')) as UpstreamEnvelope;
        } catch {
          return;
        }
        if (event.type === 'response.audio.delta' && typeof event.delta === 'string') {
          const chunk = Buffer.from(event.delta, 'base64');
          bytes += chunk.byteLength;
          onAudio(chunk);
          return;
        }
        if (event.type === 'response.done') {
          done();
          return;
        }
        if (event.type === 'error') {
          settled = true;
          clearTimeout(timer);
          reject(new RealtimeUpstreamError('KTT_2601', '语音服务不可用，请改用文字', { fatal: false, retryable: true }));
        }
      });
      this.ws.on('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new RealtimeUpstreamError('KTT_2604', 'TTS 音频回推失败，请改用文字', { fatal: false, retryable: true }));
      });

      try {
        this.ws.send(JSON.stringify({ type: 'input_text_buffer.append', text }));
        this.ws.send(JSON.stringify({ type: 'input_text_buffer.commit' }));
      } catch (error) {
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  abort(): void {
    if (this.aborted) return;
    this.aborted = true;
    try {
      this.ws.close(1000, 'aborted');
    } catch {
      /* ignore */
    }
    try {
      this.ws.terminate();
    } catch {
      /* ignore */
    }
  }
}

/** 建立连接并等待 session.created，返回已握手的 socket。 */
function connect(options: ResolvedOptions, model: string, extraHeaders: Record<string, string>): Promise<WebSocket> {
  return new Promise<WebSocket>((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(wsUrl(options.wsBaseUrl, model), {
      headers: { Authorization: 'Bearer ' + options.apiKey, ...extraHeaders },
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
      reject(new RealtimeUpstreamError('KTT_2601', '连接上游语音服务超时', { fatal: true, retryable: true }));
    }, options.connectTimeoutMs);
    if (timer.unref) timer.unref();

    ws.on('unexpected-response', (_request, response) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      response.resume();
      reject(
        new RealtimeUpstreamError('KTT_2601', '语音服务鉴权失败或不可用', {
          fatal: true,
          retryable: (response.statusCode ?? 502) >= 500,
          details: { upstreamStatus: response.statusCode },
        }),
      );
    });
    ws.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new RealtimeUpstreamError('KTT_2601', '语音服务不可用，请改用文字', {
          fatal: true,
          retryable: true,
          details: { reason: error instanceof Error ? error.message : String(error) },
        }),
      );
    });
    ws.on('message', (data) => {
      let event: UpstreamEnvelope;
      try {
        event = JSON.parse(toBuffer(data).toString('utf8')) as UpstreamEnvelope;
      } catch {
        return;
      }
      if (event.type === 'session.created' && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(ws);
      }
    });
  });
}

function waitForEvent(ws: WebSocket, type: string, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('error', onError);
    };
    const onMessage = (data: unknown): void => {
      let event: UpstreamEnvelope;
      try {
        event = JSON.parse(toBuffer(data).toString('utf8')) as UpstreamEnvelope;
      } catch {
        return;
      }
      if (settled) return;
      if (event.type === type) {
        settled = true;
        cleanup();
        resolve();
        return;
      }
      if (event.type === 'error') {
        settled = true;
        cleanup();
        reject(new RealtimeUpstreamError('KTT_2601', '语音服务不可用，请改用文字', { fatal: true, retryable: false }));
      }
    };
    const onError = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new RealtimeUpstreamError('KTT_2601', '语音服务不可用，请改用文字', { fatal: true, retryable: true }));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new RealtimeUpstreamError('KTT_2601', '上游会话初始化超时', { fatal: true, retryable: true }));
    }, timeoutMs);
    if (timer.unref) timer.unref();
    ws.on('message', onMessage);
    ws.on('error', onError);
  });
}

/**
 * 构造 ASR `session.update` 载荷（**协议事实来源**；独立导出以便离线断言，无需网络）。
 *
 * 真实上游实测（2026-10-09，原始输出见 logs/task-<ts>.log）：
 *  - `translation` 是 qwen3.5/3.8-livetranslate 的**必需**字段：缺失即整会话被拒，
 *    返回 `error{code:'invalid_value',message:'Invalid translation parameter.'}` 并 CLOSE 1007，
 *    导致 `openAsrSession` 失败、网关回 KTT_2601。**它才是会话被接受的充要条件。**
 *  - `modalities:['text']` **不是**拒绝原因（含 / 不含均被上游接受，对照实验见日志）；
 *    保留它是为了让会话只产出文本，避免默认 [text,audio] 额外生成翻译音频。
 */
export interface AsrSessionUpdateFrame {
  type: 'session.update';
  session: {
    modalities: string[];
    input_audio_format: string;
    sample_rate: number;
    input_audio_transcription: { model: string; language?: string };
    translation: { language: string };
    turn_detection: null;
  };
}

export function buildAsrSessionUpdate(input: {
  asrModel: string;
  locale: SpeechLocale | 'auto';
}): AsrSessionUpdateFrame {
  return {
    type: 'session.update',
    session: {
      // 只要文本输出：源语转写事件用于 ASR，翻译文本由 domain-conversation 的 LLM 通道负责。
      modalities: ['text'],
      input_audio_format: 'pcm',
      sample_rate: 16000,
      input_audio_transcription: {
        model: input.asrModel,
        ...(input.locale !== 'auto' ? { language: input.locale.split('-')[0] } : {}),
      },
      // ⚠️ 必需：qwen3.5 / qwen3.8 livetranslate 缺此字段即 "Invalid translation parameter"。
      translation: { language: 'en' },
      // 手动模式：由客户端 commit，便于 speech.end 精确控制最终结果时机。
      turn_detection: null,
    },
  };
}

export class DashScopeRealtimeSpeechUpstream implements RealtimeSpeechUpstreamPort {
  readonly providerName = 'dashscope' as const;
  private readonly options: ResolvedOptions;

  constructor(options: DashScopeRealtimeOptions) {
    this.options = resolveOptions(options);
  }

  get baseUrl(): string {
    return this.options.wsBaseUrl;
  }

  isAvailable(): boolean {
    return true;
  }

  async openAsrSession(input: {
    locale: SpeechLocale | 'auto';
    conversationId?: string | null;
    events: AsrUpstreamEvents;
  }): Promise<AsrUpstreamSession> {
    const ws = await connect(this.options, this.options.realtimeModel, { 'OpenAI-Beta': 'realtime=v1' });
    const session = new DashScopeAsrSession(ws, input.events, this.options.finishTimeoutMs);
    ws.send(JSON.stringify(buildAsrSessionUpdate({ asrModel: this.options.asrModel, locale: input.locale })));
    await waitForEvent(ws, 'session.updated', this.options.connectTimeoutMs);
    return session;
  }

  async openTtsSession(input: { locale: SpeechLocale; voice?: string }): Promise<TtsUpstreamSession> {
    const ws = await connect(this.options, this.options.ttsModel, {});
    const session = new DashScopeTtsSession(ws, this.options.ttsTimeoutMs);
    ws.send(
      JSON.stringify({
        type: 'session.update',
        session: {
          voice: input.voice && input.voice.trim().length > 0 ? input.voice.trim() : 'Cherry',
          response_format: 'pcm',
          sample_rate: DASHSCOPE_TTS_SAMPLE_RATE_HZ,
          mode: 'commit',
        },
      }),
    );
    await waitForEvent(ws, 'session.updated', this.options.connectTimeoutMs);
    return session;
  }
}

/** 便捷工厂：从解析后的环境配置构建 DashScope 实时上游。 */
export function createRealtimeSpeechUpstream(options: DashScopeRealtimeOptions): DashScopeRealtimeSpeechUpstream {
  return new DashScopeRealtimeSpeechUpstream(options);
}
