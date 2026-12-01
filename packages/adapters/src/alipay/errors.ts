/**
 * @ktt/adapters / alipay / errors —— 支付宝适配器错误（供领域层映射为 KTT_2502 / KTT_2503 / KTT_2501）
 */
export type AlipayErrorCode =
  | 'ALIPAY_SIGNATURE_INVALID'
  | 'ALIPAY_MERCHANT_MISMATCH'
  | 'ALIPAY_NOTIFICATION_INVALID'
  | 'ALIPAY_CURRENCY_MISMATCH'
  | 'ALIPAY_CONFIG_INVALID'
  | 'ALIPAY_NETWORK_ERROR'
  | 'ALIPAY_RESPONSE_ERROR';

export class AlipayProviderError extends Error {
  readonly code: AlipayErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: AlipayErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'AlipayProviderError';
    this.code = code;
    this.details = details;
  }
}
