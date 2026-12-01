/**
 * @ktt/domain-conversation / domain / semantic-router —— 语义检索路由（ARCH_SPEC v1.0.18 §4.4）。
 *
 * 判定三分：店名 / 品类 / 判不出。
 *  - 品类由 BGE-M3 向量与品类标签的余弦相似度决定（≥ SEMANTIC_CATEGORY_THRESHOLD）；
 *  - embedding 不可用或超时时退化为同义词词典，结果标记 degraded；
 *  - 店名判定不依赖本模块：调用方在该模块判为“非品类”时继续走既有 query 硬过滤。
 * 本模块不做任何 IO 之外的业务判断，也不引入 LLM 调用。
 */
import type { AppLocale } from './intents-reexport.ts';
import { LEISURE_KINDS, matchLeisureKindBySynonyms } from './leisure-kinds.ts';

/** 品类判定阈值（初始冻结值，标定后回写架构）。 */
export const SEMANTIC_CATEGORY_THRESHOLD = 0.8;
/**
 * 单次 embedding 超时上限，超时即降级，不阻断对话。
 * 实测：CPU 上 BGE-M3 首次调用含模型预热，150ms 会频繁误降级（同一句话一次成功一次失败）；
 * 调整为 1200ms 后稳定。降级路径仍保留，embedding 服务真挂时不受影响。
 */
export const SEMANTIC_EMBEDDING_TIMEOUT_MS = 1200;

export interface SemanticEmbedder {
  embed(input: { locale: AppLocale; texts: string[] }): Promise<number[][]>;
}

export type SemanticRoute = 'category_term' | 'merchant_name' | 'unclear';

export interface SemanticClassification {
  route: SemanticRoute;
  kindCode: string | null;
  score: number;
  degraded: boolean;
  matchedBy: 'vector' | 'synonym' | 'none';
}

const kindVectorCache = new Map<string, number[]>();

function normalizeVector(vector: readonly number[]): number[] {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const norm = Math.sqrt(sum);
  if (!Number.isFinite(norm) || norm === 0) return [...vector];
  return vector.map((value) => value / norm);
}

/** 余弦相似度；输入先归一化，避免依赖上游是否已 L2 归一化。 */
export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length === 0 || left.length !== right.length) return 0;
  const a = normalizeVector(left);
  const b = normalizeVector(right);
  let dot = 0;
  for (let index = 0; index < a.length; index += 1) dot += a[index]! * b[index]!;
  return dot;
}

/**
 * 逐同义词建向量并按品类分组。
 * 实测：把同义词拼成长串再做嵌入会显著稀释语义（「洗脚」自身仅 0.7089），
 * 因此必须**每个同义词单独嵌入，取该品类的最高相似度**。
 */
async function ensureKindVectors(embedder: SemanticEmbedder, locale: AppLocale): Promise<Map<string, number[][]>> {
  const pending: Array<{ code: string; text: string }> = [];
  for (const kind of LEISURE_KINDS) {
    for (const alias of kind.synonyms[locale]) {
      const cacheKey = kind.code + '\u0000' + locale + '\u0000' + alias;
      if (!kindVectorCache.has(cacheKey)) pending.push({ code: kind.code, text: alias });
    }
  }
  if (pending.length > 0) {
    const vectors = await embedder.embed({ locale, texts: pending.map((item) => item.text) });
    pending.forEach((item, index) => {
      const vector = vectors[index];
      if (Array.isArray(vector) && vector.length > 0) {
        kindVectorCache.set(item.code + '\u0000' + locale + '\u0000' + item.text, normalizeVector(vector));
      }
    });
  }
  const result = new Map<string, number[][]>();
  for (const kind of LEISURE_KINDS) {
    const list: number[][] = [];
    for (const alias of kind.synonyms[locale]) {
      const vector = kindVectorCache.get(kind.code + '\u0000' + locale + '\u0000' + alias);
      if (vector) list.push(vector);
    }
    if (list.length > 0) result.set(kind.code, list);
  }
  return result;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SEMANTIC_TIMEOUT')), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 把用户短语判定为「品类 / 非品类（交给店名路径） / 判不出」。
 * 同义词精确命中优先于向量（受控词表比模糊相似更可靠）。
 */
export async function classifyLeisureTerm(
  term: unknown,
  locale: AppLocale,
  embedder: SemanticEmbedder | null,
): Promise<SemanticClassification> {
  if (typeof term !== 'string' || term.trim().length === 0) {
    return { route: 'unclear', kindCode: null, score: 0, degraded: false, matchedBy: 'none' };
  }

  // 精确同义词命中才直接判为品类（「洗脚」「修脚」）；
  // 「边境足疗」这类店名只是“包含”品类词，交由向量与店名路径处理，避免把点名商户泛化成品类。
  const synonym = matchLeisureKindBySynonyms(term);
  if (synonym) {
    const normalizedTerm = term.replace(/\s+/g, '').toLowerCase();
    const normalizedAlias = synonym.alias.replace(/\s+/g, '').toLowerCase();
    if (normalizedTerm === normalizedAlias) {
      return { route: 'category_term', kindCode: synonym.code, score: 1, degraded: false, matchedBy: 'synonym' };
    }
  }

  if (embedder) {
    try {
      const kindVectors = await withTimeout(ensureKindVectors(embedder, locale), SEMANTIC_EMBEDDING_TIMEOUT_MS * 4);
      const [termVector] = await withTimeout(
        embedder.embed({ locale, texts: [term.trim()] }),
        SEMANTIC_EMBEDDING_TIMEOUT_MS,
      );
      if (Array.isArray(termVector) && termVector.length > 0) {
        let bestCode: string | null = null;
        let bestScore = 0;
        for (const [code, vectors] of kindVectors) {
          for (const vector of vectors) {
            const score = cosineSimilarity(termVector, vector);
            if (score > bestScore) {
              bestScore = score;
              bestCode = code;
            }
          }
        }
        if (bestCode !== null && bestScore >= SEMANTIC_CATEGORY_THRESHOLD) {
          return { route: 'category_term', kindCode: bestCode, score: bestScore, degraded: false, matchedBy: 'vector' };
        }
        return { route: 'merchant_name', kindCode: null, score: bestScore, degraded: false, matchedBy: 'vector' };
      }
    } catch {
      return { route: 'unclear', kindCode: null, score: 0, degraded: true, matchedBy: 'none' };
    }
  }

  // embedding 不可用：词典已在上方尝试过，未命中即判不出（降级标记）。
  return { route: 'unclear', kindCode: null, score: 0, degraded: !embedder, matchedBy: 'none' };
}

/** 仅测试使用：清空品类向量缓存。 */
export function resetSemanticRouterForTests(): void {
  kindVectorCache.clear();
}
