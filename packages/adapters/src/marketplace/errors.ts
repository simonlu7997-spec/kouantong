/**
 * @ktt/adapters / marketplace / errors —— 1688/淘宝适配器错误
 * 领域层据此映射为 KTT_2301（商品官方 API 暂不可用）。
 */
export type MarketplaceErrorCode =
  | 'MARKETPLACE_CONFIG_INVALID'
  | 'MARKETPLACE_NETWORK_ERROR'
  | 'MARKETPLACE_RESPONSE_ERROR'
  | 'MARKETPLACE_SIGNATURE_INVALID'
  | 'MARKETPLACE_RATE_LIMITED'
  | 'MARKETPLACE_CURSOR_INVALID';

export class MarketplaceProviderError extends Error {
  readonly code: MarketplaceErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: MarketplaceErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'MarketplaceProviderError';
    this.code = code;
    this.details = details;
  }
}
