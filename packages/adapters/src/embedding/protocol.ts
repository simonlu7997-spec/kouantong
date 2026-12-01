/**
 * @ktt/adapters / embedding / protocol —— 本地 BGE-M3 向量服务 HTTP 协议（纯函数）
 * 契约由 infra/docker/embedding/server.py 提供：POST /embed、GET /health。
 */
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL_NAME } from '@ktt/domain-catalog';
import { EmbeddingProviderError } from './errors.ts';

export interface EmbeddingRequest {
  texts: string[];
  locale: string;
}

export function embeddingUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '') + '/embed';
}

export function healthUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '') + '/health';
}

export function buildEmbedRequest(input: { locale: string; texts: string[] }): EmbeddingRequest {
  return { texts: input.texts, locale: input.locale };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 解析 /embed 响应并逐项校验 1024 维；数量或维度不符即抛错（调用方视为不可用）。 */
export function parseEmbedResponse(raw: string, expectedCount: number): number[][] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new EmbeddingProviderError('EMBEDDING_RESPONSE_ERROR', '向量服务响应不是合法 JSON', {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  const embeddings = (parsed as { embeddings?: unknown }).embeddings;
  if (!Array.isArray(embeddings)) {
    throw new EmbeddingProviderError('EMBEDDING_RESPONSE_ERROR', '向量服务响应缺少 embeddings 数组');
  }
  if (embeddings.length !== expectedCount) {
    throw new EmbeddingProviderError('EMBEDDING_RESPONSE_ERROR', '向量数量与请求不一致', {
      expected: expectedCount,
      actual: embeddings.length,
    });
  }
  return embeddings.map((vector, index) => {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS || !vector.every(isFiniteNumber)) {
      throw new EmbeddingProviderError(
        'EMBEDDING_DIMENSION_MISMATCH',
        '第 ' + String(index) + ' 项向量不是 ' + String(EMBEDDING_DIMENSIONS) + ' 维有限数值',
        { index },
      );
    }
    return vector as number[];
  });
}

/** 解析 /health；解析失败一律视为未就绪（绝不假装可用）。 */
export function parseHealthResponse(raw: string): { model: 'BAAI/bge-m3'; dimensions: 1024; ready: boolean } {
  try {
    const parsed = JSON.parse(raw) as { ready?: unknown };
    return { model: EMBEDDING_MODEL_NAME, dimensions: EMBEDDING_DIMENSIONS, ready: parsed.ready === true };
  } catch {
    return { model: EMBEDDING_MODEL_NAME, dimensions: EMBEDDING_DIMENSIONS, ready: false };
  }
}
