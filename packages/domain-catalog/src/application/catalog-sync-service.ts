/**
 * @ktt/domain-catalog / application / catalog-sync-service —— 官方商品同步用例
 * （ARCH_SPEC Task 12 / §6.3 规则 3 / §2.5 外部 API 超时与重试）
 *
 * 语义要点：
 * - 去重：所有写入走 products.upsert，依赖 (source_platform, source_product_id) 唯一键；
 *   同一批数据重复同步不会产生重复行。
 * - 游标（水位）：仅在整批成功后才推进；失败时写 last_error 并保持旧游标，任务重试从头拉取（幂等）。
 * - 模式：授权前仅允许 incremental；full 必须由服务端拒绝，不得入队或落库。
 */
import type {
  ClockPort,
  MarketplacePort,
  MarketplaceSyncCursorRepositoryPort,
  ProductCategoryRepositoryPort,
  ProductRepositoryPort,
  SourcePlatform,
} from '../ports/index.ts';

export type CatalogSyncMode = 'incremental' | 'full';

export interface CatalogSyncDeps {
  products: ProductRepositoryPort;
  cursors: MarketplaceSyncCursorRepositoryPort;
  provider: MarketplacePort;
  platform: SourcePlatform;
  clock: ClockPort;
  categories?: ProductCategoryRepositoryPort;
}

export interface CatalogSyncInput {
  /** 同步范围（对应 marketplace_sync_cursors.sync_scope，如 'onsale'、'all'）。 */
  scope: string;
  mode?: CatalogSyncMode;
  limit?: number;
}

export interface CatalogSyncSummary {
  platform: SourcePlatform;
  scope: string;
  mode: CatalogSyncMode;
  fetched: number;
  created: number;
  updated: number;
  cursor: string | null;
  cursorAdvanced: boolean;
  /** 本次新增/更新的商品 id：用于同步完成后只对变化的商品入队翻译。 */
  changedProductIds: string[];
}

export class CatalogSyncAuthorizationError extends Error {
  readonly code = 'CATALOG_SYNC_FULL_NOT_AUTHORIZED';

  constructor(platform: SourcePlatform) {
    super('未取得平台书面授权前禁止 full 商品同步：' + platform);
    this.name = 'CatalogSyncAuthorizationError';
  }
}

/** 记录可运维的错误串：结构上带 code 的错误（如 Provider 错误）保留其错误码，便于告警与重试定位。 */
function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = (error as { code?: unknown }).code;
  return (typeof code === 'string' && code !== '' ? code + ': ' : '') + error.message;
}

export class CatalogSyncService {
  readonly deps: CatalogSyncDeps;

  constructor(deps: CatalogSyncDeps) {
    this.deps = deps;
  }

  async sync(input: CatalogSyncInput): Promise<CatalogSyncSummary> {
    const mode: CatalogSyncMode = input.mode ?? 'incremental';
    if (mode === 'full') throw new CatalogSyncAuthorizationError(this.deps.platform);
    const limit = input.limit ?? 50;
    const { platform, scope } = { platform: this.deps.platform, scope: input.scope };
    const current = await this.deps.cursors.get(platform, scope);
    const previousCursor = current ? current.cursorValue : null;

    const request: { cursor?: string; limit: number } = { limit };
    if (mode === 'incremental' && previousCursor) request.cursor = previousCursor;

    let result;
    try {
      result = await this.deps.provider.fetchChanged(request);
    } catch (error) {
      // 游标不推进：失败必须保持旧水位，重试时重放同一区间。
      await this.deps.cursors.saveError({
        sourcePlatform: platform,
        syncScope: scope,
        error: messageOf(error),
        at: this.deps.clock.now(),
      });
      throw error;
    }

    let created = 0;
    let updated = 0;
    const changedProductIds: string[] = [];
    for (const item of result.items) {
      if (item.sourcePlatform !== platform) {
        throw new Error(
          'marketplace provider 返回了错误平台的数据：期望 ' + platform + '，实际 ' + item.sourcePlatform,
        );
      }
      let categoryId: string | null = null;
      if (item.categoryCode && this.deps.categories) {
        const category = await this.deps.categories.findByCode(item.categoryCode);
        categoryId = category ? category.id : null;
      }
      const outcome = await this.deps.products.upsert({
        sourcePlatform: item.sourcePlatform,
        sourceProductId: item.sourceProductId,
        titleZh: item.titleZh,
        sourceUrl: item.sourceUrl,
        imageUrl: item.imageUrl ?? null,
        minPriceFen: item.minPriceFen ?? null,
        maxPriceFen: item.maxPriceFen ?? null,
        currency: item.currency ?? 'CNY',
        sellerName: item.sellerName ?? null,
        attributes: item.attributes ?? {},
        sourceUpdatedAt: item.sourceUpdatedAt ?? null,
        categoryId,
      });
      if (outcome.created) created += 1;
      else updated += 1;
      changedProductIds.push(outcome.record.id);
    }

    const nextCursor = result.cursor ?? previousCursor;
    await this.deps.cursors.saveSuccess({
      sourcePlatform: platform,
      syncScope: scope,
      cursorValue: nextCursor,
      at: this.deps.clock.now(),
    });

    return {
      platform,
      scope,
      mode,
      fetched: result.items.length,
      created,
      updated,
      cursor: nextCursor,
      cursorAdvanced: nextCursor !== previousCursor,
      changedProductIds,
    };
  }
}
