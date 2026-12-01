/**
 * @ktt/adapters / embedding / factory —— EmbeddingPort 装配
 *
 * 生产/bootstrap 使用 http（指向本地 BGE-M3 CPU 容器 EMBEDDING_BASE_URL）；
 * 测试注入 stub（确定性、无模型推理）。模式为显式参数，不新增环境变量。
 */
import { EMBEDDING_DIMENSIONS, type EmbeddingPort } from '@ktt/domain-catalog';
import { HttpEmbeddingProvider, type EmbeddingHttpTransport } from './real-embedder.ts';
import { StubEmbeddingProvider } from './stub-embedder.ts';

export type EmbeddingProviderMode = 'http' | 'stub';

export interface EmbeddingConfigInput {
  mode: EmbeddingProviderMode;
  baseUrl: string;
  model: string;
  dimensions: number;
  timeoutMs?: number;
}

export interface EmbeddingProviderBundle {
  mode: EmbeddingProviderMode;
  model: string;
  dimensions: number;
  provider: EmbeddingPort;
}

export function createEmbeddingProvider(
  config: EmbeddingConfigInput,
  deps: { transport?: EmbeddingHttpTransport } = {},
): EmbeddingProviderBundle {
  if (config.mode === 'stub') {
    const provider = new StubEmbeddingProvider();
    return { mode: 'stub', model: provider.model, dimensions: EMBEDDING_DIMENSIONS, provider };
  }
  const provider = new HttpEmbeddingProvider({
    baseUrl: config.baseUrl,
    model: config.model,
    dimensions: config.dimensions,
    ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
    ...(deps.transport ? { transport: deps.transport } : {}),
  });
  return { mode: 'http', model: config.model, dimensions: config.dimensions, provider };
}
