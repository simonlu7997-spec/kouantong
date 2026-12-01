/**
 * @ktt/adapters / embedding / real-embedder —— 本地 BGE-M3 CPU 容器 HTTP 客户端（ARCH_SPEC §7.8）
 *
 * 所有网络调用经可注入 EmbeddingHttpTransport（默认 fetch + 超时）；
 * health() 失败返回 ready:false，绝不伪造「已接通」；embed() 失败抛 EmbeddingProviderError，
 * 由 CatalogEmbeddingService.embedQuery 捕获并降级关键词检索。
 */
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL_NAME,
  type AppLocale,
  type EmbeddingPort,
} from '@ktt/domain-catalog';
import { EmbeddingProviderError } from './errors.ts';
import {
  buildEmbedRequest,
  embeddingUrl,
  healthUrl,
  parseEmbedResponse,
  parseHealthResponse,
} from './protocol.ts';

export interface EmbeddingHttpTransport {
  postJson(url: string, body: unknown, headers: Record<string, string>): Promise<string>;
  getJson(url: string, headers: Record<string, string>): Promise<string>;
}

export interface HttpEmbeddingOptions {
  baseUrl: string;
  model: string;
  dimensions: number;
  timeoutMs?: number;
  transport?: EmbeddingHttpTransport;
}

const DEFAULT_TIMEOUT_MS = 10000;

function defaultTransport(timeoutMs: number): EmbeddingHttpTransport {
  return {
    async postJson(url, body, headers) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      return response.text();
    },
    async getJson(url, headers) {
      const response = await fetch(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      return response.text();
    },
  };
}

export class HttpEmbeddingProvider implements EmbeddingPort {
  readonly options: HttpEmbeddingOptions;
  private readonly transport: EmbeddingHttpTransport;

  constructor(options: HttpEmbeddingOptions) {
    this.options = options;
    this.transport = options.transport ?? defaultTransport(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  }

  async embed(input: { locale: AppLocale; texts: string[] }): Promise<number[][]> {
    if (input.texts.length === 0) return [];
    let raw: string;
    try {
      raw = await this.transport.postJson(
        embeddingUrl(this.options.baseUrl),
        buildEmbedRequest({ locale: input.locale, texts: input.texts }),
        { accept: 'application/json' },
      );
    } catch (error) {
      throw new EmbeddingProviderError('EMBEDDING_NETWORK_ERROR', 'BGE-M3 向量服务调用失败', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    return parseEmbedResponse(raw, input.texts.length);
  }

  async health(): Promise<{ model: 'BAAI/bge-m3'; dimensions: 1024; ready: boolean }> {
    try {
      const raw = await this.transport.getJson(healthUrl(this.options.baseUrl), { accept: 'application/json' });
      return parseHealthResponse(raw);
    } catch {
      return { model: EMBEDDING_MODEL_NAME, dimensions: EMBEDDING_DIMENSIONS, ready: false };
    }
  }
}
