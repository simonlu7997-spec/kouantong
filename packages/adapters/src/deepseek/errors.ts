/**
 * @ktt/adapters / deepseek / errors —— DeepSeek 适配器错误
 * 领域层据此映射为 KTT_2401（AI 服务不可用，已降级规则流程）。
 */
export type DeepSeekErrorCode =
  | 'DEEPSEEK_CONFIG_INVALID'
  | 'DEEPSEEK_NETWORK_ERROR'
  | 'DEEPSEEK_RESPONSE_ERROR'
  | 'DEEPSEEK_INVALID_OUTPUT';

export class DeepSeekProviderError extends Error {
  readonly code: DeepSeekErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: DeepSeekErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'DeepSeekProviderError';
    this.code = code;
    this.details = details;
  }
}
