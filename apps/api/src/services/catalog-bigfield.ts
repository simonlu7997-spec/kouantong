/**
 * @ktt/api / services / catalog-bigfield —— 京东大字段（图文详情 + 参数）。
 *
 * 触发：每日同步链（sync → translate → advice → bigfield），也可手工入队。
 * 约束：sceneId=1；itemIds 必须是「商转 itemId」；单批 ≤10；结果写 attributes.bigfield。
 */
import type { JobHandler, JobQueuePort, JobEnqueueInput } from '@ktt/jobs';
import type { ProductRecord } from '@ktt/domain-catalog';
import { RealJdBigfieldProvider, JD_BIGFIELD_MAX_BATCH } from '@ktt/adapters';

export const CATALOG_BIGFIELD_JOB_TYPE = 'catalog.bigfield';
const DEFAULT_LIMIT = 10;
/** 大字段（图文详情/参数）变化很慢，7 天内不重复拉取。 */
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface CatalogBigfieldJobPayload {
  productIds?: string[];
  limit?: number;
  force?: boolean;
}

export interface CatalogBigfieldDeps {
  products: {
    listByIds(ids: string[]): Promise<ProductRecord[]>;
    patch(id: string, patch: { attributesPatch?: Record<string, unknown> }): Promise<ProductRecord | null>;
  };
  credentials: { gatewayUrl: string; appKey: string; appSecret: string } | null;
  logger?: {
    info: (obj: unknown, msg?: string) => void;
    error: (obj: unknown, msg?: string) => void;
  };
}

export async function enqueueCatalogBigfield(
  jobs: JobQueuePort,
  payload: CatalogBigfieldJobPayload,
  options: { runAt?: Date; dedupeKey?: string } = {},
): Promise<string> {
  const input: JobEnqueueInput = { jobType: CATALOG_BIGFIELD_JOB_TYPE, payload };
  if (options.runAt) input.runAt = options.runAt;
  if (options.dedupeKey) input.dedupeKey = options.dedupeKey;
  return jobs.enqueue(input);
}

function bigfieldOf(product: ProductRecord): Record<string, unknown> | null {
  const attrs = (product.attributes ?? {}) as Record<string, unknown>;
  const value = attrs.bigfield;
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function isFresh(bigfield: Record<string, unknown> | null): boolean {
  if (!bigfield) return false;
  const at = typeof bigfield.fetchedAt === 'string' ? Date.parse(bigfield.fetchedAt) : Number.NaN;
  return Number.isFinite(at) && Date.now() - at < TTL_MS;
}

/** 构造 Worker 处理器：单批最多 10 个商品，失败只记录不拖垮整批。 */
export function createCatalogBigfieldHandler(deps: CatalogBigfieldDeps): JobHandler {
  return async (payload: unknown): Promise<void> => {
    const data = (payload ?? {}) as CatalogBigfieldJobPayload;
    if (!deps.credentials) {
      deps.logger?.info({}, '未配置京东联盟凭据，跳过大字段拉取');
      return;
    }
    const ids = Array.isArray(data.productIds) ? data.productIds.filter(Boolean) : [];
    if (ids.length === 0) return;
    const limit = Math.min(Math.max(Number(data.limit ?? DEFAULT_LIMIT), 1), JD_BIGFIELD_MAX_BATCH);
    const products = (await deps.products.listByIds(ids)).slice(0, limit);

    // 只处理带商转 itemId 且（无缓存 或 过期 或 force）的商品
    const targets: Array<{ product: ProductRecord; itemId: string }> = [];
    for (const product of products) {
      const attrs = (product.attributes ?? {}) as Record<string, unknown>;
      const itemId = typeof attrs.jdItemId === 'string' ? attrs.jdItemId : '';
      if (itemId === '') continue;
      if (!data.force && isFresh(bigfieldOf(product))) continue;
      targets.push({ product, itemId });
    }
    if (targets.length === 0) {
      deps.logger?.info({ total: products.length }, '大字段均有缓存，跳过');
      return;
    }

    const provider = new RealJdBigfieldProvider(deps.credentials);
    let fetched = 0;
    let updated = 0;
    for (let offset = 0; offset < targets.length; offset += JD_BIGFIELD_MAX_BATCH) {
      const chunk = targets.slice(offset, offset + JD_BIGFIELD_MAX_BATCH);
      let records;
      try {
        records = await provider.fetch({ itemIds: chunk.map((item) => item.itemId) });
      } catch (error) {
        deps.logger?.error(
          { err: error instanceof Error ? error.message : String(error), size: chunk.length },
          '大字段拉取失败',
        );
        continue;
      }
      fetched += records.length;
      const byItemId = new Map(records.map((record) => [record.itemId, record]));
      for (const target of chunk) {
        const record = byItemId.get(target.itemId);
        if (!record) continue;
        const attrs = (target.product.attributes ?? {}) as Record<string, unknown>;
        await deps.products.patch(target.product.id, {
          attributesPatch: {
            bigfield: {
              mainSkuId: record.mainSkuId,
              productId: record.productId,
              skuStatus: record.skuStatus,
              detailImages: record.detailImages,
              gallery: record.gallery,
              params: record.params,
              baseBigFieldInfo: record.baseBigFieldInfo,
              categoryInfo: record.categoryInfo,
              fetchedAt: new Date().toISOString(),
              source: { method: 'jd.union.open.goods.bigfield.query', sceneId: 1, jdItemId: target.itemId },
              ...(attrs.spuid ? { spuid: attrs.spuid } : {}),
            },
          },
        });
        updated += 1;
      }
    }
    deps.logger?.info({ requested: targets.length, fetched, updated }, '大字段拉取完成');
  };
}
