/**
 * @ktt/domain-communication / application / realtime-session —— 实时语音网关应用服务（ARCH_SPEC §7.9 / Task 25）
 *
 * 职责（§4.1 #14）：会话状态、帧校验、上游转发、ASR 文本回传、TTS 音频流回推、中止与超时清理。
 * 传输层（apps/api/src/routes/speech-gateway）只做升级、鉴权、帧收发与错误映射；协议细节只在 adapter。
 *
 * 事件序列（§7.9 主序列）：
 *   speech.start → speech.ready → audio* → speech.end → asr.final → assistant.text
 *   → tts.start → tts.audio* → tts.end
 * asr.partial* 可穿插在 audio* 期间。
 */
import { KttError } from '@ktt/contracts';
import {
  mapDetectedLocale,
  speechStartSchema,
  SPEECH_ERROR_CODES,
  SPEECH_EVENTS,
  SPEECH_FRAME_MAX_BYTES,
  SPEECH_FRAME_MIN_BYTES,
  type AssistantStructuredResult,
  type SpeechEndReason,
  type SpeechLocale,
  type SpeechStartEvent,
} from '@ktt/contracts';
import { textFallbackFor } from '../domain/fallback.ts';
import {
  classifySpeechError,
  consoleSpeechDiagnostics,
  speechDiagnosticReason,
  type SpeechDiagnosticStage,
  type SpeechDiagnosticsPort,
} from '../domain/diagnostics.ts';
import type { ClockPort, IdGeneratorPort } from '../ports/index.ts';
import {
  RealtimeUpstreamError,
  REALTIME_MAX_FRAME_VIOLATIONS,
  type AsrUpstreamSession,
  type RealtimeClientPort,
  type RealtimeSpeechUpstreamPort,
  type ReplyGeneratorPort,
} from '../ports/realtime.ts';

export type SpeechSessionState =
  | 'starting'
  | 'ready'
  | 'ending'
  | 'processing'
  | 'ended'
  | 'closed';

/** 哈萨克语专用西里尔字母（俄语不使用这些字母）。 */
const KAZAKH_ONLY_LETTERS = /[әғқңөұүһі]/iu;
const CYRILLIC_LETTERS = /[\u0400-\u04FF]/;
const CJK_LETTERS = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;

/**
 * 从转写文本推断说话语言（上游未上报语种时的兜底）。
 * 判定顺序：CJK → zh-CN；西里尔 → 含哈萨克专有字母则 kk-KZ，否则 ru-RU；其余 → null。
 */
export function inferLocaleFromText(text: string): SpeechLocale | null {
  if (text.trim().length === 0) return null;
  if (CJK_LETTERS.test(text)) return 'zh-CN';
  if (CYRILLIC_LETTERS.test(text)) return KAZAKH_ONLY_LETTERS.test(text) ? 'kk-KZ' : 'ru-RU';
  return null;
}
export interface SpeechRealtimeGatewayDeps {
  upstream: RealtimeSpeechUpstreamPort;
  replies: ReplyGeneratorPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  /** 单会话最长存活秒数（§7.9 超时中止）。 */
  sessionTtlSeconds: number;
  /** 三语 TTS 音色（可选，缺省由上游决定）。 */
  voiceFor?: (locale: SpeechLocale) => string | undefined;
  /** 结构化诊断出口（审查 P1-7）：实时语音失败/降级不得静默；缺省走 consoleSpeechDiagnostics。 */
  diagnostics?: SpeechDiagnosticsPort;
}

export interface OpenSessionInput {
  visitorId: string;
  client: RealtimeClientPort;
  start: SpeechStartEvent;
}

interface UpstreamFailure {
  code: 'KTT_2601' | 'KTT_2604';
  message: string;
  retryable: boolean;
  fatal: boolean;
  details?: Record<string, unknown>;
}

export class SpeechRealtimeSession {
  readonly sessionId: string;
  readonly visitorId: string;
  private readonly deps: SpeechRealtimeGatewayDeps;
  private readonly client: RealtimeClientPort;
  private readonly startEvent: SpeechStartEvent;
  private state: SpeechSessionState = 'starting';
  private readonly ttsEnabled: boolean;
  private asr: AsrUpstreamSession | null = null;
  private ttlTimer: ReturnType<typeof setTimeout> | null = null;
  private sequence = 0;
  private frameViolations = 0;
  private finalText: string | null = null;
  private finalLocales: SpeechLocale[] = [];
  private finalized = false;

  constructor(input: {
    sessionId: string;
    deps: SpeechRealtimeGatewayDeps;
    visitorId: string;
    client: RealtimeClientPort;
    startEvent: SpeechStartEvent;
  }) {
    this.sessionId = input.sessionId;
    this.deps = input.deps;
    this.visitorId = input.visitorId;
    this.client = input.client;
    this.startEvent = input.startEvent;
    this.ttsEnabled = input.startEvent.tts.enabled;
  }

  getState(): SpeechSessionState {
    return this.state;
  }

  /** 建立上游 ASR 会话并发送 speech.ready。 */
  async start(): Promise<void> {
    if (!this.deps.upstream.isAvailable()) {
      this.emitError(SPEECH_ERROR_CODES.unavailable, '语音服务不可用，请改用文字', {
        fatal: true,
        retryable: false,
      });
      this.close();
      return;
    }
    try {
      this.asr = await this.deps.upstream.openAsrSession({
        locale: this.startEvent.locale,
        conversationId: this.startEvent.conversationId ?? null,
        events: {
          onPartial: (text, locales) => this.handlePartial(text, locales),
          onFinal: (text, locales, confidence) => this.handleFinal(text, locales, confidence),
          onError: (error) => this.handleUpstreamFailure(error),
          onClose: (reason) => this.handleUpstreamClose(reason),
        },
      });
    } catch (error) {
      const failure = toFailure(error);
      this.recordDiagnostic('realtime.start', failure.code, error);
      this.emitError(failure.code, failure.message, {
        fatal: true,
        retryable: failure.retryable,
        details: failure.details,
      });
      this.close();
      return;
    }
    this.state = 'ready';
    this.armTtl();
    this.client.sendText({
      event: SPEECH_EVENTS.ready,
      requestId: this.startEvent.requestId,
      sessionId: this.sessionId,
      acceptedAudio: this.startEvent.audio,
      provider: this.deps.upstream.providerName,
    });
  }

  /** 客户端二进制帧（裸 PCM）。 */
  sendAudio(pcm: Buffer): void {
    if (this.state !== 'ready') {
      this.emitError(SPEECH_ERROR_CODES.outOfOrder, 'WebSocket 事件顺序或会话状态冲突', {
        fatal: this.state !== 'starting',
        retryable: false,
        details: { state: this.state },
      });
      if (this.state === 'starting' || this.state === 'ended' || this.state === 'closed') this.close();
      return;
    }
    const invalid =
      pcm.byteLength < SPEECH_FRAME_MIN_BYTES ||
      pcm.byteLength % 2 !== 0 ||
      pcm.byteLength > SPEECH_FRAME_MAX_BYTES;
    if (invalid) {
      this.frameViolations += 1;
      const fatal = this.frameViolations >= REALTIME_MAX_FRAME_VIOLATIONS;
      this.emitError(SPEECH_ERROR_CODES.badFrame, '音频帧不符合契约（PCM/帧长）', {
        fatal,
        retryable: false,
        details: { byteLength: pcm.byteLength, maxBytes: SPEECH_FRAME_MAX_BYTES, violations: this.frameViolations },
      });
      if (fatal) this.close();
      return;
    }
    try {
      this.asr?.appendAudio(pcm);
    } catch (error) {
      this.handleUpstreamFailure(error);
    }
  }

  /** 客户端 speech.end。 */
  async end(reason: SpeechEndReason): Promise<void> {
    if (this.state !== 'ready') {
      if (this.state === 'ending' || this.state === 'processing' || this.state === 'ended' || this.state === 'closed') {
        return;
      }
      this.emitError(SPEECH_ERROR_CODES.outOfOrder, '尚未开始即结束语音会话', {
        fatal: true,
        retryable: false,
      });
      this.close();
      return;
    }
    if (reason === 'client_cancel') {
      this.state = 'ended';
      this.asr?.abort();
      this.asr = null;
      this.clearTtl();
      this.close();
      return;
    }
    this.state = 'ending';
    try {
      await this.asr?.finish();
    } catch (error) {
      this.handleUpstreamFailure(error);
      return;
    }
    const afterFinish = this.getState();
    if (afterFinish === 'closed' || afterFinish === 'ended') return;
    this.clearTtl();
    if (!this.finalized || this.finalText === null) {
      // 上游未给出最终结果：按 §7.9 提示改用文字，保留文本兜底。
      this.emitError(SPEECH_ERROR_CODES.upstreamInterrupted, '上游实时流中断，请改用文字或重试', {
        fatal: true,
        retryable: true,
      });
      this.close();
      return;
    }
    const locale = this.resolveResultLocale();
    this.sequence += 1;
    this.client.sendText({
      event: SPEECH_EVENTS.asrFinal,
      requestId: this.startEvent.requestId,
      sessionId: this.sessionId,
      sequence: this.sequence,
      text: this.finalText,
      detectedLocales: this.finalLocales,
      isFinal: true,
    });
    await this.deliverReplyAndTts(locale);
  }

  /** 连接断开/中止：释放上游与定时器（幂等）。 */
  abort(_reason: string): void {
    this.clearTtl();
    try {
      this.asr?.abort();
    } catch (error) {
      this.recordDiagnostic('realtime.cleanup', 'KTT_9000', error);
    }
    this.asr = null;
    if (this.state !== 'closed') this.state = 'closed';
  }

  /**
   * 决定本轮「助手回复 + TTS 音色」使用的语言。
   *
   * 2026-10-12（所有者要求）：**输出语言跟随识别到的说话语言** —— 说哈语回哈语、说俄语回俄语、
   * 说中文回中文。此前实现优先取 `speech.start` 的 locale（客户端界面语言，默认 zh-CN），
   * 于是 ASR 已正确识别哈语、回复与 TTS 却仍走中文。
   *
   * 回退链：ASR 识别语种 → `speech.start` 显式 locale（非 auto）→ zh-CN。
   * 依据：ARCH_SPEC §2 允许输出语言与「用户输入语言或会话 locale」一致，本实现取前者。
   */
  private resolveResultLocale(): SpeechLocale {
    const detected = this.finalLocales[0];
    if (detected) return detected;
    // 2026-10-12 实测：DashScope 实时 ASR 的 completed 事件**不带 language 字段**（localesOf 恒为空），
    // 此时若退回 speech.start 的 locale（客户端界面语言，默认 zh-CN），说哈语/俄语会收到中文回复。
    // 因此增加「按转写文本推断语种」兜底。
    const inferred = inferLocaleFromText(this.finalText ?? '');
    if (inferred) return inferred;
    if (this.startEvent.locale !== 'auto') return this.startEvent.locale;
    return 'zh-CN';
  }

  private handlePartial(text: string, locales: SpeechLocale[]): void {
    if (this.state !== 'ready' && this.state !== 'ending') return;
    if (text.trim().length === 0) return;
    this.sequence += 1;
    this.client.sendText({
      event: SPEECH_EVENTS.asrPartial,
      requestId: this.startEvent.requestId,
      sessionId: this.sessionId,
      sequence: this.sequence,
      text,
      detectedLocales: locales.length > 0 ? locales : this.detectedFromFinal(),
      isFinal: false,
    });
  }

  private detectedFromFinal(): SpeechLocale[] {
    return this.finalLocales;
  }

  private handleFinal(text: string, locales: SpeechLocale[], _confidence?: number): void {
    this.finalized = true;
    this.finalText = text;
    this.finalLocales = locales;
  }

  private handleUpstreamFailure(error: unknown): void {
    if (this.state === 'closed' || this.state === 'ended') return;
    const failure = toFailure(error);
    this.recordDiagnostic('realtime.upstream', failure.code, error);
    const locale = this.resolveResultLocale();
    this.emitError(failure.code, failure.message, {
      fatal: true,
      retryable: failure.retryable,
      details: { ...failure.details, fallbackShortcuts: textFallbackFor(locale).shortcuts },
    });
    this.close();
  }

  private handleUpstreamClose(reason: string): void {
    if (this.state !== 'ready' && this.state !== 'ending') return;
    this.emitError(SPEECH_ERROR_CODES.upstreamInterrupted, '上游实时流中断，请改用文字或重试', {
      fatal: true,
      retryable: true,
      details: { reason },
    });
    this.close();
  }

  private async deliverReplyAndTts(locale: SpeechLocale): Promise<void> {
    this.state = 'processing';
    const text = this.finalText ?? '';
    let replyText: string;
    let replyLocale: SpeechLocale = locale;
    let fallback = false;
    // §7.9：结构化结果随 assistant.text 一次原子回传（复用 §7.3 同名 Schema）。
    let conversationId: string | undefined =
      this.startEvent.conversationId !== undefined && this.startEvent.conversationId.length > 0
        ? this.startEvent.conversationId
        : undefined;
    let structured: AssistantStructuredResult | undefined;
    try {
      const reply = await this.deps.replies.reply({
        visitorId: this.visitorId,
        locale,
        text,
        conversationId: conversationId ?? null,
      });
      replyText = reply.text;
      replyLocale = reply.locale;
      fallback = reply.fallback;
      // 服务端在 speech.start 未提供会话时创建并回传 conversationId。
      if (reply.conversationId) conversationId = reply.conversationId;
      if (reply.structured) structured = reply.structured;
    } catch (error) {
      fallback = true;
      const notice = textFallbackFor(locale);
      replyText = notice.notice;
      // 审查 P1-7：回答生成失败不再静默 —— 分类记录后仍保持既有 KTT_2401 降级语义。
      this.recordDiagnostic('realtime.reply', SPEECH_ERROR_CODES.conversationFailed, error);
      this.emitError(SPEECH_ERROR_CODES.conversationFailed, 'AI 服务不可用，已降级为文本', {
        fatal: false,
        retryable: true,
      });
    }
    this.client.sendText({
      event: SPEECH_EVENTS.assistantText,
      requestId: this.startEvent.requestId,
      sessionId: this.sessionId,
      locale: replyLocale,
      text: replyText,
      fallback,
      ...(conversationId ? { conversationId } : {}),
      ...(structured ?? {}),
    });
    if (!this.ttsEnabled) {
      this.state = 'ended';
      this.close();
      return;
    }
    await this.streamTts(replyLocale, replyText);
  }

  private async streamTts(locale: SpeechLocale, text: string): Promise<void> {
    let tts;
    try {
      tts = await this.deps.upstream.openTtsSession({
        locale,
        ...(this.voiceFor(locale) ? { voice: this.voiceFor(locale) } : {}),
      });
    } catch (error) {
      const failure = toFailure(error);
      this.recordDiagnostic('realtime.tts', failure.code, error);
      this.emitError(failure.code, failure.message, { fatal: false, retryable: true });
      this.state = 'ended';
      this.close();
      return;
    }
    this.client.sendText({
      event: SPEECH_EVENTS.ttsStart,
      requestId: this.startEvent.requestId,
      sessionId: this.sessionId,
      locale,
      encoding: tts.encoding,
      sampleRateHz: tts.sampleRateHz,
      channels: tts.channels,
    });
    try {
      const result = await tts.synthesize(text, (chunk) => {
        if (chunk.byteLength > 0) this.client.sendBinary(chunk);
      });
      this.client.sendText({
        event: SPEECH_EVENTS.ttsEnd,
        requestId: this.startEvent.requestId,
        sessionId: this.sessionId,
        ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
      });
    } catch (error) {
      const failure = toFailure(error);
      this.recordDiagnostic('realtime.tts', failure.code, error);
      this.emitError(failure.code, failure.message, { fatal: false, retryable: true });
    }
    this.state = 'ended';
    this.close();
  }

  private voiceFor(locale: SpeechLocale): string | undefined {
    const voice = this.startEvent.tts.voice ?? this.deps.voiceFor?.(locale);
    return voice && voice.trim().length > 0 ? voice.trim() : undefined;
  }

  private emitError(
    code: string,
    message: string,
    options: { fatal: boolean; retryable: boolean; details?: Record<string, unknown> },
  ): void {
    try {
      this.client.sendText({
        event: SPEECH_EVENTS.error,
        requestId: this.startEvent.requestId,
        sessionId: this.sessionId,
        error: { code, message, ...(options.details ? { details: options.details } : {}) },
        fatal: options.fatal,
        retryable: options.retryable,
      });
    } catch (error) {
      // client 已断开：记录（不静默），但不冒泡影响收尾。
      this.recordDiagnostic('realtime.cleanup', 'KTT_9000', error);
    }
  }

  /** 结构化诊断：统一附带 requestId/sessionId/conversationId/provider（审查 P1-7）。 */
  private recordDiagnostic(stage: SpeechDiagnosticStage, code: string, error: unknown): void {
    (this.deps.diagnostics ?? consoleSpeechDiagnostics).record({
      stage,
      code,
      errorClass: classifySpeechError(error),
      reason: speechDiagnosticReason(error),
      requestId: this.startEvent.requestId,
      sessionId: this.sessionId,
      conversationId: this.startEvent.conversationId ?? null,
      provider: this.deps.upstream.providerName,
    });
  }

  private armTtl(): void {
    const ms = Math.max(1, this.deps.sessionTtlSeconds) * 1000;
    this.ttlTimer = setTimeout(() => {
      if (this.state === 'ready') {
        this.emitError(SPEECH_ERROR_CODES.outOfOrder, '语音会话超时，已中止', {
          fatal: true,
          retryable: true,
          details: { ttlSeconds: this.deps.sessionTtlSeconds },
        });
      }
      this.abort('ttl');
      this.close();
    }, ms);
    if (typeof this.ttlTimer === 'object' && this.ttlTimer !== null && 'unref' in this.ttlTimer) {
      (this.ttlTimer as { unref: () => void }).unref();
    }
  }

  private clearTtl(): void {
    if (this.ttlTimer) {
      clearTimeout(this.ttlTimer);
      this.ttlTimer = null;
    }
  }

  private close(): void {
    this.clearTtl();
    if (this.state !== 'closed') this.state = 'closed';
    try {
      this.client.close(1000, 'session_complete');
    } catch (error) {
      this.recordDiagnostic('realtime.cleanup', 'KTT_9000', error);
    }
  }
}

export class SpeechRealtimeGatewayService {
  readonly deps: SpeechRealtimeGatewayDeps;

  constructor(deps: SpeechRealtimeGatewayDeps) {
    this.deps = deps;
  }

  /** 校验 speech.start 并建立会话（返回的会话由传输层持有）。 */
  async openSession(input: OpenSessionInput): Promise<SpeechRealtimeSession> {
    const parsed = speechStartSchema.safeParse(input.start);
    if (!parsed.success) {
      throw new KttError('KTT_1000', 'speech.start 校验失败', { issues: parsed.error.issues });
    }
    const session = new SpeechRealtimeSession({
      sessionId: this.deps.ids.next(),
      deps: this.deps,
      visitorId: input.visitorId,
      client: input.client,
      startEvent: parsed.data,
    });
    await session.start();
    return session;
  }
}

function toFailure(error: unknown): UpstreamFailure {
  if (error instanceof RealtimeUpstreamError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      fatal: error.fatal,
      details: error.details,
    };
  }
  if (error instanceof KttError) {
    return {
      code: error.code === 'KTT_2601' ? 'KTT_2601' : 'KTT_2604',
      message: error.message,
      retryable: true,
      fatal: false,
    };
  }
  return {
    code: 'KTT_2604',
    message: '上游实时流中断，请改用文字或重试',
    retryable: true,
    fatal: false,
    details: { reason: error instanceof Error ? error.message : String(error) },
  };
}

export { mapDetectedLocale };
