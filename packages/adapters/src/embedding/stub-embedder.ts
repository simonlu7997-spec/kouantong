/**
 * @ktt/adapters / embedding / stub-embedder —— 可注入的确定性向量实现（测试 / 本地开发）
 *
 * 契约与真实 BGE-M3 一致（1024 维、L2 归一化），但用字符/词 n-gram 哈希生成向量：
 * 共享 token 的文本余弦相似度更高，因此可在无模型推理的情况下验证向量检索排序。
 * 支持 failNext / setReady 模拟向量服务不可用，验证关键词降级。
 */
import { createHash } from 'node:crypto';
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL_NAME,
  type AppLocale,
  type EmbeddingPort,
} from '@ktt/domain-catalog';
import { EmbeddingProviderError } from './errors.ts';

function tokenize(text: string): string[] {
  const normalized = text.normalize('NFC').toLowerCase();
  const tokens: string[] = [];
  for (const run of normalized.split(/[^\p{L}\p{N}]+/u)) {
    if (run === '') continue;
    tokens.push(run);
    for (let i = 0; i + 1 < run.length; i += 1) tokens.push(run.slice(i, i + 2));
  }
  return tokens.length > 0 ? tokens : [normalized];
}

/** 确定性 1024 维向量（hashing trick + L2 归一化）。 */
export function deterministicVector(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const token of tokenize(text)) {
    const digest = createHash('sha256').update(token).digest();
    for (let i = 0; i < 8; i += 1) {
      const offset = i * 4;
      const value =
        (((digest[offset] as number) << 24) |
          ((digest[offset + 1] as number) << 16) |
          ((digest[offset + 2] as number) << 8) |
          (digest[offset + 3] as number)) >>>
        0;
      const slot = value % EMBEDDING_DIMENSIONS;
      vector[slot] = (vector[slot] ?? 0) + 1;
    }
  }
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((value) => value / norm);
}

export interface StubEmbeddingCall {
  locale: AppLocale;
  texts: string[];
}

export class StubEmbeddingProvider implements EmbeddingPort {
  readonly model = EMBEDDING_MODEL_NAME;
  readonly calls: StubEmbeddingCall[] = [];
  private ready = true;
  private failTimes = 0;
  private failError: EmbeddingProviderError | null = null;

  /** 注入下一次调用的失败（times 次），用于验证向量不可用时的关键词降级。 */
  failNext(error: EmbeddingProviderError, times = 1): void {
    this.failTimes = times;
    this.failError = error;
  }

  setReady(ready: boolean): void {
    this.ready = ready;
  }

  async health(): Promise<{ model: 'BAAI/bge-m3'; dimensions: 1024; ready: boolean }> {
    return { model: EMBEDDING_MODEL_NAME, dimensions: EMBEDDING_DIMENSIONS, ready: this.ready };
  }

  async embed(input: { locale: AppLocale; texts: string[] }): Promise<number[][]> {
    this.calls.push({ locale: input.locale, texts: [...input.texts] });
    if (!this.ready) {
      throw new EmbeddingProviderError('EMBEDDING_UNAVAILABLE', 'stub: 向量服务不可用');
    }
    if (this.failTimes > 0 && this.failError) {
      this.failTimes -= 1;
      throw new EmbeddingProviderError(this.failError.code, this.failError.message, this.failError.details);
    }
    return input.texts.map((text) => deterministicVector(text));
  }
}
