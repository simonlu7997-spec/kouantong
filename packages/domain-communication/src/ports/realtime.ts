/**
 * @ktt/domain-communication / ports / realtime —— 实时语音网关 Port（ARCH_SPEC §7.9 / Task 25）
 *
 * 领域层只描述「能力」，不出现任何供应商 SDK/协议细节：
 *  - RealtimeSpeechUpstreamPort：上游实时 ASR/TTS 会话工厂（由 @ktt/adapters/src/speech 实现，协议只在那层）；
 *  - ReplyGeneratorPort：ASR 最终文本 → 助手回答（由 domain-conversation 注入；失败时返回兜底文本）；
 *  - RealtimeClientPort：下游客户端（WebSocket 连接）的发送/关闭能力（由 apps/api 传输层实现）。
 */
import type { AssistantStructuredResult, SpeechLocale } from '@ktt/contracts';
import type { AppLocale } from './index.ts';

/** 下游客户端（每个 WS 连接一个实时语音会话）。 */
export interface RealtimeClientPort {
  sendText(event: Record<string, unknown>): void;
  sendBinary(chunk: Buffer): void;
  close(code?: number, reason?: string): void;
}

/** 上游会话错误：code 直接映射 §7.9 补充错误码。 */
export class RealtimeUpstreamError extends Error {
  readonly code: 'KTT_2601' | 'KTT_2604';
  readonly retryable: boolean;
  readonly fatal: boolean;
  readonly details: Record<string, unknown>;

  constructor(
    code: 'KTT_2601' | 'KTT_2604',
    message: string,
    options: { retryable?: boolean; fatal?: boolean; details?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.name = 'RealtimeUpstreamError';
    this.code = code;
    this.retryable = options.retryable ?? true;
    this.fatal = options.fatal ?? false;
    this.details = options.details ?? {};
  }
}

export interface AsrUpstreamEvents {
  /** 中间识别结果（0..n 次，文本为当前累积部分结果）。 */
  onPartial(text: string, detectedLocales: SpeechLocale[]): void;
  /** 最终识别结果（正常结束后一次）。 */
  onFinal(text: string, detectedLocales: SpeechLocale[], confidence?: number): void;
  onError(error: RealtimeUpstreamError): void;
  /** 上游非预期关闭（会话仍在进行时）。 */
  onClose(reason: string): void;
}

export interface AsrUpstreamSession {
  /** 转发一段裸 PCM（16kHz/16bit/mono）；会话已结束时应忽略。 */
  appendAudio(pcm: Buffer): void;
  /** 音频发送完成，要求上游给出最终结果；resolve 时最终结果已通过 onFinal 回调送达。 */
  finish(): Promise<void>;
  /** 立即中止并释放上游资源（不再产生回调）。 */
  abort(): void;
}

export interface TtsUpstreamSession {
  readonly encoding: string;
  readonly sampleRateHz: number;
  readonly channels: number;
  /** 合成为流式音频块；每块通过 onAudio 回调推送。 */
  synthesize(text: string, onAudio: (chunk: Buffer) => void): Promise<{ durationMs?: number }>;
  abort(): void;
}

export interface RealtimeSpeechUpstreamPort {
  readonly providerName: 'dashscope' | 'stub';
  isAvailable(): boolean;
  openAsrSession(input: {
    locale: SpeechLocale | 'auto';
    conversationId?: string | null;
    events: AsrUpstreamEvents;
  }): Promise<AsrUpstreamSession>;
  openTtsSession(input: { locale: SpeechLocale; voice?: string }): Promise<TtsUpstreamSession>;
}

/**
 * ASR 最终文本 → 助手回答（§7.9）。
 *
 * `structured` 为 §7.3 `POST /conversations/:id/messages` 的同名结构化结果，随 `assistant.text`
 * 一次原子回传，客户端据此直接渲染、不再复用 HTTP /messages（消除重复 LLM 调用）。
 * 实现方（domain-conversation 接线）失败时返回兜底文本而非抛错；此时不返回结构（客户端走 HTTP 降级）。
 */
export interface ReplyGeneratorResult {
  text: string;
  locale: SpeechLocale;
  fallback: boolean;
  code?: string;
  /** 本次结果所属会话（speech.start 未提供时由服务端创建）。 */
  conversationId?: string;
  /** §7.9 结构化结果（复用 §7.3 同名 Schema）；缺省表示无法原子回传。 */
  structured?: AssistantStructuredResult;
}

export interface ReplyGeneratorPort {
  reply(input: {
    visitorId: string;
    locale: SpeechLocale;
    text: string;
    conversationId?: string | null;
  }): Promise<ReplyGeneratorResult>;
}

/** 语音会话保留策略：实时帧只做转发，不落盘（§7.9：内存帧仅保留最小窗口）。 */
export const REALTIME_MAX_FRAME_VIOLATIONS = 3;

export type { AppLocale };
