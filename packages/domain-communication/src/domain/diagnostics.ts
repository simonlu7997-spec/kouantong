/**
 * @ktt/domain-communication / domain / diagnostics —— 语音失败与降级的结构化可观测出口（审查 P1-7）。
 *
 * 目的：语音/ASR 的降级（Provider 不可用、上游异常、内部错误）**不得静默继续**。
 * 每条失败路径都产出结构化诊断事件：stage（阶段）+ code（**既有对外错误码，语义不变**）
 * + errorClass（错误归类）+ 关联 id（requestId/sessionId/conversationId/provider）。
 *
 * 隐私（§2.4）：只记录脱敏后的简短原因，**严禁**记录音频内容与完整文本。
 *
 * 未注入出口时使用 consoleSpeechDiagnostics（结构化 stderr），不新增依赖、不改变对外契约。
 */
export type SpeechDiagnosticStage =
  | 'transcription.asr'
  | 'realtime.start'
  | 'realtime.upstream'
  | 'realtime.reply'
  | 'realtime.tts'
  | 'realtime.cleanup';

/** 错误归类：禁止把内部错误（程序 bug/数据库）伪装成供应商降级（审查 P1-7）。 */
export type SpeechErrorClass =
  | 'provider_unavailable'
  | 'upstream'
  | 'domain'
  | 'internal';

export interface SpeechDiagnosticEvent {
  stage: SpeechDiagnosticStage;
  /** 既有对外错误码（KTT_2601/KTT_2604/KTT_2401…）；不新增、不改语义。 */
  code: string;
  errorClass: SpeechErrorClass;
  /** 脱敏后的简短原因（截断，不含音频/完整文本）。 */
  reason?: string;
  requestId?: string;
  sessionId?: string;
  conversationId?: string | null;
  provider?: string;
}

export interface SpeechDiagnosticsPort {
  record(event: SpeechDiagnosticEvent): void;
}

/** 默认出口：最小结构化 stderr 输出（与 pino 共存，无需新依赖）。 */
export const consoleSpeechDiagnostics: SpeechDiagnosticsPort = {
  record(event) {
    console.error('[ktt:speech] ' + JSON.stringify(event));
  },
};

/** 归类任意异常，避免契约/程序错误被合并进「上游不可用」。 */
export function classifySpeechError(error: unknown): SpeechErrorClass {
  const name = error instanceof Error ? error.name : typeof error;
  if (name === 'RealtimeUpstreamError') return 'upstream';
  if (name === 'SpeechUnavailableError') return 'provider_unavailable';
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string') {
    if (/^KTT_/.test(code)) return 'domain';
    if (/^(SPEECH_CONFIG_INVALID|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE)/.test(code)) {
      return 'upstream';
    }
  }
  return 'internal';
}

/** 从任意异常抽取一段可安全记录的简短原因（URL/令牌等已由调用方脱敏）。 */
export function speechDiagnosticReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 200);
}
