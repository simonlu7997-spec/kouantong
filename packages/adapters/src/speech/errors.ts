/**
 * @ktt/adapters / speech / errors —— 语音适配器错误
 * 领域层据此映射为 KTT_2601（语音服务不可用，请改用文字）或配置错误。
 */
export type SpeechErrorCode =
  | 'SPEECH_CONFIG_INVALID'
  | 'SPEECH_UNAVAILABLE'
  | 'SPEECH_NETWORK_ERROR'
  | 'SPEECH_RESPONSE_ERROR';

export class SpeechProviderError extends Error {
  readonly code: SpeechErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: SpeechErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'SpeechProviderError';
    this.code = code;
    this.details = details;
  }
}
