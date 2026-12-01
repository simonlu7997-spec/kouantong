/**
 * @ktt/adapters / embedding / errors —— BGE-M3 向量适配器错误
 * 领域层据此降级为关键词检索（ARCH_SPEC §7.2 KTT_2302：向量服务不可用，已降级关键词检索）。
 */
export type EmbeddingErrorCode =
  | 'EMBEDDING_CONFIG_INVALID'
  | 'EMBEDDING_NETWORK_ERROR'
  | 'EMBEDDING_RESPONSE_ERROR'
  | 'EMBEDDING_DIMENSION_MISMATCH'
  | 'EMBEDDING_UNAVAILABLE';

export class EmbeddingProviderError extends Error {
  readonly code: EmbeddingErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: EmbeddingErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'EmbeddingProviderError';
    this.code = code;
    this.details = details;
  }
}
