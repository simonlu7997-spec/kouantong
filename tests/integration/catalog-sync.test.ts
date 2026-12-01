/**
 * 集成测试：商品池同步、去重与同步游标（ARCH_SPEC Task 12 / §6.3 规则 3 / §2.5 重试语义）
 * 真实 PostgreSQL；官方 API 用 stub Provider（无 App Key 的可插拔实现）。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MarketplaceProduct } from '../../packages/domain-catalog/src/index.ts';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildCatalogUseCases, type CatalogUseCases } from '../../apps/api/src/bootstrap/catalog.ts';
import { MarketplaceProviderError, StubMarketplaceProvider } from '../../packages/adapters/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test', MARKETPLACE_PROVIDER: 'stub', DEEPSEEK_TRANSLATE_PROVIDER: 'stub' });
const SCOPE = 'it12-scope';
const ID_PREFIX = 'it12-';
const PLATFORM = 'taobao' as const;

let context: DbContext;
let repositories: Repositories;
let catalog: CatalogUseCases;

function item(id: string, modified: string, title = '商品' + id): MarketplaceProduct {
  return {
    sourcePlatform: PLATFORM,
    sourceProductId: id,
    titleZh: title,
    sourceUrl: 'https://item.taobao.com/' + id,
    minPriceFen: 1000,
    maxPriceFen: 2000,
    sellerName: '测试商家',
    sourceUpdatedAt: modified,
  };
}

async function cleanup(): Promise<void> {
  await context.pool.query('DELETE FROM products WHERE source_product_id LIKE $1', [ID_PREFIX + '%']);
  await context.pool.query('DELETE FROM marketplace_sync_cursors WHERE sync_scope = $1', [SCOPE]);
}

async function productCount(): Promise<number> {
  const result = await context.pool.query('SELECT count(*)::int AS n FROM products WHERE source_product_id LIKE $1', [
    ID_PREFIX + '%',
  ]);
  return result.rows[0].n as number;
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-catalog-sync' });
  repositories = createRepositories(context.db);
  catalog = buildCatalogUseCases({ env, repositories });
  await context.pool.query('SELECT 1');
});

beforeEach(cleanup);

afterAll(async () => {
  await cleanup();
  await context.close();
});

describe('CatalogSyncService（stub Provider）', () => {
  it('插入商品并依赖唯一键去重；增量变更只更新不新增', async () => {
    const seed = [item(ID_PREFIX + '1', '2026-10-01T00:00:00.000Z'), item(ID_PREFIX + '2', '2026-10-02T00:00:00.000Z')];
    const provider = new StubMarketplaceProvider({ platform: PLATFORM, seed });
    const sync = catalog.createSyncService({ platform: PLATFORM, provider });
    const first = await sync.sync({ scope: SCOPE, limit: 10 });
    expect(first.created).toBe(2);
    expect(first.updated).toBe(0);
    expect(await productCount()).toBe(2);

    provider.addOrUpdate(item(ID_PREFIX + '1', '2026-10-03T00:00:00.000Z', '商品1 更新'));
    const second = await sync.sync({ scope: SCOPE, limit: 10 });
    expect(second.created).toBe(0);
    expect(second.updated).toBe(1);
    expect(await productCount()).toBe(2);
  });

  it('授权前拒绝 full 同步，且不落库', async () => {
    const seed = [item(ID_PREFIX + '1', '2026-10-01T00:00:00.000Z')];
    const sync = catalog.createSyncService({ platform: PLATFORM, provider: new StubMarketplaceProvider({ platform: PLATFORM, seed }) });
    await expect(sync.sync({ scope: SCOPE, mode: 'full', limit: 10 })).rejects.toMatchObject({
      code: 'CATALOG_SYNC_FULL_NOT_AUTHORIZED',
    });
    expect(await productCount()).toBe(0);
  });

  it('增量同步推进游标，无新变更时返回空且水位不变', async () => {
    const seed = [item(ID_PREFIX + '1', '2026-10-01T00:00:00.000Z')];
    const sync = catalog.createSyncService({ platform: PLATFORM, provider: new StubMarketplaceProvider({ platform: PLATFORM, seed }) });
    const first = await sync.sync({ scope: SCOPE, limit: 10 });
    expect(first.created).toBe(1);
    expect(first.cursorAdvanced).toBe(true);

    const cursorRow = await repositories.marketplaceSyncCursors.get(PLATFORM, SCOPE);
    expect(cursorRow?.cursorValue).not.toBeNull();
    expect(cursorRow?.lastSuccessAt).not.toBeNull();
    expect(cursorRow?.lastError).toBeNull();

    const second = await sync.sync({ scope: SCOPE, limit: 10 });
    expect(second.fetched).toBe(0);
    expect(second.cursorAdvanced).toBe(false);
  });

  it('增量同步拉取游标之后的新变更', async () => {
    const provider = new StubMarketplaceProvider({
      platform: PLATFORM,
      seed: [item(ID_PREFIX + '1', '2026-10-01T00:00:00.000Z')],
    });
    const sync = catalog.createSyncService({ platform: PLATFORM, provider });
    await sync.sync({ scope: SCOPE, limit: 10 });

    provider.addOrUpdate(item(ID_PREFIX + '2', '2026-10-08T00:00:00.000Z'));
    const incremental = await sync.sync({ scope: SCOPE, limit: 10 });
    expect(incremental.fetched).toBe(1);
    expect(incremental.created).toBe(1);
    expect(await productCount()).toBe(2);
  });

  it('分页：limit 生效，多次同步取完整窗口', async () => {
    const seed = [
      item(ID_PREFIX + '1', '2026-10-01T00:00:00.000Z'),
      item(ID_PREFIX + '2', '2026-10-02T00:00:00.000Z'),
      item(ID_PREFIX + '3', '2026-10-03T00:00:00.000Z'),
    ];
    const sync = catalog.createSyncService({ platform: PLATFORM, provider: new StubMarketplaceProvider({ platform: PLATFORM, seed }) });
    const pageOne = await sync.sync({ scope: SCOPE, limit: 2 });
    expect(pageOne.fetched).toBe(2);
    const pageTwo = await sync.sync({ scope: SCOPE, limit: 2 });
    expect(pageTwo.fetched).toBe(1);
    expect(await productCount()).toBe(3);
  });

  it('官方 API 失败不推进游标并记录 last_error；重试后成功清零', async () => {
    const provider = new StubMarketplaceProvider({
      platform: PLATFORM,
      seed: [item(ID_PREFIX + '1', '2026-10-01T00:00:00.000Z')],
    });
    const sync = catalog.createSyncService({ platform: PLATFORM, provider });
    const first = await sync.sync({ scope: SCOPE, limit: 10 });
    const watermarkBefore = first.cursor;

    provider.failNext(new MarketplaceProviderError('MARKETPLACE_NETWORK_ERROR', '模拟官方 API 不可用'));
    await expect(sync.sync({ scope: SCOPE, limit: 10 })).rejects.toBeInstanceOf(MarketplaceProviderError);

    const failedRow = await repositories.marketplaceSyncCursors.get(PLATFORM, SCOPE);
    expect(failedRow?.cursorValue).toBe(watermarkBefore);
    expect(failedRow?.lastError).toContain('MARKETPLACE_NETWORK_ERROR');

    const retried = await sync.sync({ scope: SCOPE, limit: 10 });
    expect(retried.fetched).toBe(0);
    const recovered = await repositories.marketplaceSyncCursors.get(PLATFORM, SCOPE);
    expect(recovered?.lastError).toBeNull();
  });
});
