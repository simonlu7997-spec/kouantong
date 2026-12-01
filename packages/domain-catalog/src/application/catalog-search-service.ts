/**
 * @ktt/domain-catalog / application / catalog-search-service —— 商品检索分层与官方 API 兜底回填
 * （ARCH_SPEC Task 15 / §6.3 规则 3 / §7.3 searchMode / §7.2 KTT_2102·KTT_2301·KTT_2302）
 *
 * 分层与降级链（每层触发条件可测）：
 *   1) 关键词层：始终执行（本地池 title/description/keywords ILIKE + FTS）；
 *   2) 向量层：embedQuery 成功时执行并按相似度排序；向量不可用 → 仅返回关键词层（KTT_2302 语义，不报错）；
 *   3) 官方 API 兜底层：本地命中数 < minLocalResults 且允许兜底时调用官方 Provider，
 *      先把结果 Upsert 进商品池（§6.3 规则 3）再返回，绝不返回未入池的原始结果。
 */
import { computeContentHash, deriveKeywords } from '../domain/content-hash.ts';
import {
  CATALOG_SOURCE_LOCALE,
  type AppLocale,
  type CatalogSearchHit,
  type CatalogSearchRepositoryPort,
  type ClockPort,
  type MarketplacePort,
  type ProductRepositoryPort,
  type ProductTranslationRepositoryPort,
  type SourcePlatform,
} from '../ports/index.ts';
import type { CatalogEmbeddingService } from './embedding-index-service.ts';

export type CatalogSearchMode = 'vector' | 'keyword' | 'official_api';

/** 官方 API 兜底 Provider（按平台绑定，实现位于 packages/adapters/src/marketplace）。 */
export interface CatalogMarketplaceFallback {
  platform: SourcePlatform;
  provider: MarketplacePort;
}

export interface CatalogSearchDeps {
  search: CatalogSearchRepositoryPort;
  products: ProductRepositoryPort;
  translations: ProductTranslationRepositoryPort;
  embeddings: CatalogEmbeddingService;
  clock: ClockPort;
  /** 未提供 = 关闭官方 API 兜底层。 */
  marketplace?: CatalogMarketplaceFallback;
  /** 本地命中不足该数时触发官方兜底（默认 1）。 */
  minLocalResults?: number;
  /**
   * 向量层最低余弦相似度（默认 0.3）：低于阈值的 ANN 近邻视为无命中，
   * 让关键词层/官方兜底层继续生效（避免「任意查询都返回最近邻」）。
   */
  vectorMinScore?: number;
}

export interface CatalogSearchInput {
  query: string;
  locale: AppLocale;
  limit?: number;
  categoryId?: string | null;
  /** false = 只用本地池，不调用官方 API。 */
  allowOfficialFallback?: boolean;
}

export interface CatalogSearchItem {
  productId: string;
  locale: AppLocale;
  title: string;
  score: number;
  matchLayer: CatalogSearchMode;
  sourcePlatform: SourcePlatform;
  sourceUrl: string;
  imageUrl: string | null;
  minPriceFen: number | null;
  maxPriceFen: number | null;
  currency: string;
  sellerName: string | null;
}

export interface CatalogSearchResult {
  mode: CatalogSearchMode;
  items: CatalogSearchItem[];
  /** 向量层是否可用（false = 已降级关键词检索，对应 KTT_2302）。 */
  vectorAvailable: boolean;
  officialApiUsed: boolean;
  officialApiError: string | null;
  /** 本次兜底写入商品池的行数。 */
  backfilled: number;
  searchedAt: Date;
}

type RankedHit = CatalogSearchHit & { layer: CatalogSearchMode };

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = (error as { code?: unknown }).code;
  return (typeof code === 'string' && code !== '' ? code + ': ' : '') + error.message;
}

/** 向量层在前、关键词层补位；按 productId 去重，保持确定性顺序。 */
export function mergeHits(vectorHits: CatalogSearchHit[], keywordHits: CatalogSearchHit[], limit: number): RankedHit[] {
  const merged: RankedHit[] = [];
  const seen = new Set<string>();
  for (const hit of vectorHits) {
    if (seen.has(hit.productId)) continue;
    seen.add(hit.productId);
    merged.push({ ...hit, layer: 'vector' });
  }
  for (const hit of keywordHits) {
    if (seen.has(hit.productId)) continue;
    seen.add(hit.productId);
    merged.push({ ...hit, layer: 'keyword' });
  }
  return merged.slice(0, limit);
}

export class CatalogSearchService {
  readonly deps: CatalogSearchDeps;

  constructor(deps: CatalogSearchDeps) {
    this.deps = deps;
  }

  async search(input: CatalogSearchInput): Promise<CatalogSearchResult> {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
    const minLocal = Math.max(1, this.deps.minLocalResults ?? 1);
    const query = input.query.trim();
    const category = input.categoryId ?? null;

    // ── 第 1 层：关键词（始终执行，保证向量不可用时仍有结果）──
    const keywordHits = query === '' ? [] : await this.deps.search.searchByKeyword({
      query,
      locale: input.locale,
      limit,
      ...(category ? { categoryId: category } : {}),
    });

    // ── 第 2 层：向量（可用时优先；不可用/异常一律降级，不抛出）──
    const minVectorScore = this.deps.vectorMinScore ?? 0.3;
    let vectorHits: CatalogSearchHit[] = [];
    let vectorAvailable = false;
    if (query !== '') {
      const embedding = await this.deps.embeddings.embedQuery({ locale: input.locale, text: query });
      if (embedding) {
        try {
          const found = await this.deps.search.searchByVector({
            embedding,
            locale: input.locale,
            limit,
            ...(category ? { categoryId: category } : {}),
          });
          vectorHits = found.filter((hit) => hit.score >= minVectorScore);
          vectorAvailable = true;
        } catch {
          vectorAvailable = false;
        }
      }
    }

    let mode: CatalogSearchMode = vectorHits.length > 0 ? 'vector' : 'keyword';
    const merged = mergeHits(vectorHits, keywordHits, limit);
    let officialApiUsed = false;
    let officialApiError: string | null = null;
    let backfilled = 0;

    // ── 第 3 层：官方 API 兜底回填（本地不足且允许时触发）──
    if (input.allowOfficialFallback !== false && merged.length < minLocal && query !== '') {
      officialApiUsed = true;
      const fallback = await this.fallbackOfficial({ query, locale: input.locale, limit });
      backfilled = fallback.backfilled;
      officialApiError = fallback.error;
      if (fallback.hits.length > 0) {
        const seen = new Set(merged.map((hit) => hit.productId));
        for (const hit of fallback.hits) {
          if (seen.has(hit.productId)) continue;
          seen.add(hit.productId);
          merged.push(hit);
        }
        mode = 'official_api';
      }
    }

    const items = await this.hydrate(merged.slice(0, limit), input.locale);
    return {
      mode,
      items,
      vectorAvailable,
      officialApiUsed,
      officialApiError,
      backfilled,
      searchedAt: this.deps.clock.now(),
    };
  }

  /** 官方 API 兜底：先 Upsert 商品池并补齐源语言译文行，再作为官方层命中返回。 */
  private async fallbackOfficial(input: {
    query: string;
    locale: AppLocale;
    limit: number;
  }): Promise<{ hits: RankedHit[]; backfilled: number; error: string | null }> {
    const marketplace = this.deps.marketplace;
    if (!marketplace) return { hits: [], backfilled: 0, error: 'official_api_not_configured' };
    let result;
    try {
      result = await marketplace.provider.search({ queryZh: input.query, limit: input.limit });
    } catch (error) {
      return { hits: [], backfilled: 0, error: messageOf(error) };
    }
    const hits: RankedHit[] = [];
    let backfilled = 0;
    for (const item of result.items) {
      if (item.sourcePlatform !== marketplace.platform) {
        return { hits, backfilled, error: 'official_api_platform_mismatch: ' + item.sourcePlatform };
      }
      const outcome = await this.deps.products.upsert({
        sourcePlatform: marketplace.platform,
        sourceProductId: item.sourceProductId,
        titleZh: item.titleZh,
        sourceUrl: item.sourceUrl,
        imageUrl: null,
        minPriceFen: item.minPriceFen ?? null,
        maxPriceFen: item.maxPriceFen ?? null,
        currency: item.currency ?? 'CNY',
        sellerName: item.sellerName ?? null,
        attributes: {},
        sourceUpdatedAt: item.sourceUpdatedAt ?? null,
      });
      backfilled += 1;
      const contentHash = computeContentHash({ titleZh: item.titleZh });
      const existing = await this.deps.translations.get(outcome.record.id, CATALOG_SOURCE_LOCALE);
      if (!existing || existing.contentHash !== contentHash) {
        await this.deps.translations.upsert({
          productId: outcome.record.id,
          locale: CATALOG_SOURCE_LOCALE,
          title: item.titleZh,
          description: null,
          keywords: deriveKeywords(item.titleZh),
          translationModel: null,
          contentHash,
        });
      }
      hits.push({
        productId: outcome.record.id,
        locale: input.locale,
        title: item.titleZh,
        score: 0.5,
        source: 'keyword',
        layer: 'official_api',
      });
    }
    return { hits, backfilled, error: null };
  }

  private async hydrate(hits: RankedHit[], locale: AppLocale): Promise<CatalogSearchItem[]> {
    if (hits.length === 0) return [];
    const records = await this.deps.products.listByIds(hits.map((hit) => hit.productId));
    const byId = new Map(records.map((record) => [record.id, record]));
    const items: CatalogSearchItem[] = [];
    for (const hit of hits) {
      const record = byId.get(hit.productId);
      if (!record) continue;
      items.push({
        productId: hit.productId,
        locale,
        title: hit.title,
        score: hit.score,
        matchLayer: hit.layer,
        sourcePlatform: record.sourcePlatform,
        sourceUrl: record.sourceUrl,
        imageUrl: record.imageUrl,
        minPriceFen: record.minPriceFen,
        maxPriceFen: record.maxPriceFen,
        currency: record.currency,
        sellerName: record.sellerName,
      });
    }
    return items;
  }
}
