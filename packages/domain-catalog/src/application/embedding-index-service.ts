/**
 * @ktt/domain-catalog / application / embedding-index-service —— 三语向量索引用例
 * （ARCH_SPEC Task 14 / §3 向量选型 / §6.3 规则 4：向量仅在 content_hash 变化时重算）
 *
 * 语义要点：
 * - 三语：源语言 zh-CN 行由本用例补齐（商品标题即源文本），ru-RU / kk-KZ 由 Task 13 翻译产生；
 * - 幂等：默认只处理 embedding IS NULL 的行；Task 13 的 upsert 在译文变化时把向量置空，
 *   因此「内容变化 → 重算」由 embedding IS NULL 自然表达；
 * - 降级不抛出：embedder 不可用时按批记 failed，检索侧据此转为关键词检索（KTT_2302 语义）；
 * - 查询向量：embedQuery 失败返回 null，绝不抛错。
 */
import { computeContentHash, deriveKeywords } from '../domain/content-hash.ts';
import {
  CATALOG_INDEX_LOCALES,
  CATALOG_SOURCE_LOCALE,
  EMBEDDING_DIMENSIONS,
  type AppLocale,
  type ClockPort,
  type EmbeddingPort,
  type PendingEmbeddingRow,
  type ProductRecord,
  type ProductRepositoryPort,
  type ProductTranslationRepositoryPort,
} from '../ports/index.ts';

export interface CatalogEmbeddingDeps {
  products: ProductRepositoryPort;
  translations: ProductTranslationRepositoryPort;
  embedder: EmbeddingPort;
  clock: ClockPort;
  /** 写入 product_translations.embedding_model 的标识（如 BAAI/bge-m3）。 */
  embeddingModel: string;
  /** 未显式给出 productIds 时最多扫描的商品数（防止无界扫描）。 */
  maxProducts?: number;
}

export interface CatalogEmbeddingInput {
  productIds?: string[];
  locales?: AppLocale[];
  batchSize?: number;
  /** true = 忽略 embedding IS NULL 过滤，对全部行重算（模型升级 / 人工触发）。 */
  force?: boolean;
}

export interface CatalogEmbeddingLocaleSummary {
  embedded: number;
  failed: number;
}

export interface CatalogEmbeddingSummary {
  candidates: number;
  embedded: number;
  failed: number;
  batches: number;
  byLocale: Record<string, CatalogEmbeddingLocaleSummary>;
}

/** 向量文本：标题 + 关键词（与 content_hash 的源内容语义保持一致）。 */
export function buildEmbeddingDocument(row: PendingEmbeddingRow): string {
  const parts = [row.title.trim()];
  if (row.keywords.length > 0) parts.push(row.keywords.join(' '));
  return parts.filter((part) => part !== '').join(' ');
}

function isValidVector(vector: unknown): vector is number[] {
  return (
    Array.isArray(vector) &&
    vector.length === EMBEDDING_DIMENSIONS &&
    vector.every((value) => typeof value === 'number' && Number.isFinite(value))
  );
}

export class CatalogEmbeddingService {
  readonly deps: CatalogEmbeddingDeps;

  constructor(deps: CatalogEmbeddingDeps) {
    this.deps = deps;
  }

  private async loadAllProducts(): Promise<ProductRecord[]> {
    const cap = this.deps.maxProducts ?? 1000;
    const items: ProductRecord[] = [];
    let cursor: string | null = null;
    for (;;) {
      const page = await this.deps.products.list({ cursor, pageSize: Math.min(100, Math.max(cap - items.length, 1)) });
      items.push(...page.items);
      cursor = page.nextCursor;
      if (!cursor || items.length >= cap) break;
    }
    return items.slice(0, cap);
  }

  /** 补齐源语言（zh-CN）译文行：三语向量索引需要每种语言各一行。 */
  private async ensureSourceRows(products: ProductRecord[]): Promise<void> {
    for (const product of products) {
      const existing = await this.deps.translations.get(product.id, CATALOG_SOURCE_LOCALE);
      if (existing && existing.title.trim() !== '') continue;
      await this.deps.translations.upsert({
        productId: product.id,
        locale: CATALOG_SOURCE_LOCALE,
        title: product.titleZh,
        description: null,
        keywords: deriveKeywords(product.titleZh),
        translationModel: null,
        contentHash: computeContentHash({ titleZh: product.titleZh }),
      });
    }
  }

  private async embedRows(
    rows: PendingEmbeddingRow[],
    summary: CatalogEmbeddingLocaleSummary,
  ): Promise<{ embedded: number; failed: number }> {
    const texts = rows.map(buildEmbeddingDocument);
    let vectors: number[][];
    try {
      vectors = await this.deps.embedder.embed({ locale: rows[0]!.locale, texts });
    } catch {
      // 向量服务不可用：不抛出，记录失败，检索侧降级关键词。
      summary.failed += rows.length;
      return { embedded: 0, failed: rows.length };
    }
    let embedded = 0;
    let failed = 0;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i] as PendingEmbeddingRow;
      const vector = vectors[i];
      if (!isValidVector(vector)) {
        failed += 1;
        continue;
      }
      await this.deps.translations.saveEmbedding({
        productId: row.productId,
        locale: row.locale,
        embedding: vector,
        embeddingModel: this.deps.embeddingModel,
      });
      embedded += 1;
    }
    summary.embedded += embedded;
    summary.failed += failed;
    return { embedded, failed };
  }

  /** 计算并写入待补向量；键集分页保证失败批次不会阻塞后续行。 */
  async index(input: CatalogEmbeddingInput = {}): Promise<CatalogEmbeddingSummary> {
    const batchSize = Math.max(1, input.batchSize ?? 20);
    const force = input.force === true;
    const locales: AppLocale[] = [];
    for (const locale of input.locales ?? CATALOG_INDEX_LOCALES) {
      if (!locales.includes(locale)) locales.push(locale);
    }
    const products = input.productIds
      ? await this.deps.products.listByIds(input.productIds)
      : await this.loadAllProducts();

    if (locales.includes(CATALOG_SOURCE_LOCALE)) await this.ensureSourceRows(products);

    const byLocale: Record<string, CatalogEmbeddingLocaleSummary> = {};
    let embedded = 0;
    let failed = 0;
    let batches = 0;

    for (const locale of locales) {
      const summary: CatalogEmbeddingLocaleSummary = { embedded: 0, failed: 0 };
      byLocale[locale] = summary;
      let after: string | undefined;
      for (;;) {
        const rows = await this.deps.translations.listPendingEmbedding({
          locales: [locale],
          ...(input.productIds ? { productIds: input.productIds } : {}),
          limit: batchSize,
          force,
          ...(after ? { afterProductId: after } : {}),
        });
        if (rows.length === 0) break;
        batches += 1;
        const outcome = await this.embedRows(rows, summary);
        embedded += outcome.embedded;
        failed += outcome.failed;
        const last = rows[rows.length - 1] as PendingEmbeddingRow;
        after = last.productId;
        if (rows.length < batchSize) break;
      }
    }

    return { candidates: products.length, embedded, failed, batches, byLocale };
  }

  /**
   * 查询向量：向量服务不可用 / 维度不符 / 非有限值时返回 null。
   * 调用方（CatalogSearchService）据此降级关键词检索，绝不整体报错。
   */
  async embedQuery(input: { locale: AppLocale; text: string }): Promise<number[] | null> {
    const text = input.text.trim();
    if (text === '') return null;
    try {
      const health = await this.deps.embedder.health();
      if (!health.ready) return null;
      const vectors = await this.deps.embedder.embed({ locale: input.locale, texts: [text] });
      const vector = vectors[0];
      return isValidVector(vector) ? vector : null;
    } catch {
      return null;
    }
  }
}
