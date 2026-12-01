/**
 * 集成测试：商品检索分层与官方 API 兜底回填（ARCH_SPEC Task 15）
 *
 * 降级链每一层的触发条件都被覆盖：
 *  - 向量层可用 → mode=vector，且不调用官方 API；
 *  - 向量不可用 → 关键词层（mode=keyword，不报错）；
 *  - 本地池不足 → 官方 API 兜底，先 Upsert 商品池再返回（mode=official_api）；
 *  - 官方 API 失败 → 记录错误串且不抛错；
 *  - allowOfficialFallback=false → 完全不调用官方 API。
 *
 * 用专用商品类目隔离本地检索结果，避免与并行运行的其它测试文件互相污染。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CatalogEmbeddingService,
  CatalogSearchService,
  computeContentHash,
  deriveKeywords,
  systemClock,
  type AppLocale,
  type MarketplaceProduct,
} from '../../packages/domain-catalog/src/index.ts';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildCatalogUseCases } from '../../apps/api/src/bootstrap/catalog.ts';
import {
  MarketplaceProviderError,
  StubEmbeddingProvider,
  StubMarketplaceProvider,
} from '../../packages/adapters/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test', MARKETPLACE_PROVIDER: 'stub', DEEPSEEK_TRANSLATE_PROVIDER: 'stub' });
const ID_PREFIX = 'it15-';
const CATEGORY_CODE = 'it15-search';
const PLATFORM = '1688' as const;
const LOCALES: AppLocale[] = ['zh-CN', 'ru-RU', 'kk-KZ'];

let context: DbContext;
let repositories: Repositories;
let embedder: StubEmbeddingProvider;
let embeddingService: CatalogEmbeddingService;
let categoryId: string;

function officialItem(suffix: string, titleZh: string): MarketplaceProduct {
  return {
    sourcePlatform: PLATFORM,
    sourceProductId: ID_PREFIX + suffix,
    titleZh,
    sourceUrl: 'https://detail.1688.com/offer/' + ID_PREFIX + suffix,
    imageUrl: 'https://img.example.com/' + ID_PREFIX + suffix + '.jpg',
    minPriceFen: 1200,
    maxPriceFen: 1800,
    sellerName: '官方兜底商家',
  };
}

async function seedProduct(
  suffix: string,
  titleZh: string,
  translations: Partial<Record<AppLocale, string>> = {},
): Promise<string> {
  const result = await repositories.products.upsert({
    sourcePlatform: PLATFORM,
    sourceProductId: ID_PREFIX + suffix,
    titleZh,
    sourceUrl: 'https://detail.1688.com/offer/' + ID_PREFIX + suffix,
    minPriceFen: 500,
    maxPriceFen: 800,
    categoryId,
  });
  const id = result.record.id;
  for (const [locale, title] of Object.entries(translations) as Array<[AppLocale, string]>) {
    await repositories.productTranslations.upsert({
      productId: id,
      locale,
      title,
      description: null,
      keywords: deriveKeywords(title),
      translationModel: 'stub-translate',
      contentHash: computeContentHash({ titleZh }),
    });
  }
  return id;
}

async function cleanup(): Promise<void> {
  await context.pool.query('DELETE FROM products WHERE source_product_id LIKE $1', [ID_PREFIX + '%']);
}

function makeSearchService(options: {
  provider?: StubMarketplaceProvider;
  minLocalResults?: number;
  officialFallback?: boolean;
} = {}): CatalogSearchService {
  const provider = options.provider ?? new StubMarketplaceProvider({ platform: PLATFORM });
  return new CatalogSearchService({
    search: repositories.catalogSearch,
    products: repositories.products,
    translations: repositories.productTranslations,
    embeddings: embeddingService,
    clock: systemClock,
    ...(options.officialFallback === false ? {} : { marketplace: { platform: PLATFORM, provider } }),
    minLocalResults: options.minLocalResults ?? 1,
  });
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-catalog-search' });
  repositories = createRepositories(context.db);
  categoryId = (await repositories.productCategories.ensure({ code: CATEGORY_CODE, nameZh: '集成测试-检索' })).id;
  embedder = new StubEmbeddingProvider();
  embeddingService = new CatalogEmbeddingService({
    products: repositories.products,
    translations: repositories.productTranslations,
    embedder,
    clock: systemClock,
    embeddingModel: 'stub-bge-m3',
  });
  await context.pool.query('SELECT 1');
});

beforeEach(async () => {
  await cleanup();
  embedder.setReady(true);
});

afterAll(async () => {
  await cleanup();
  await context.close();
});

describe('CatalogSearchService 分层检索', () => {
  it('本地向量命中时走向量层且不调用官方 API', async () => {
    const thermos = await seedProduct('v1', '保温杯', { 'ru-RU': 'термос для воды' });
    await embeddingService.index({ productIds: [thermos], locales: LOCALES });
    const provider = new StubMarketplaceProvider({ platform: PLATFORM });

    const result = await makeSearchService({ provider }).search({
      query: 'термос',
      locale: 'ru-RU',
      limit: 5,
      categoryId,
    });
    expect(result.mode).toBe('vector');
    expect(result.vectorAvailable).toBe(true);
    expect(result.officialApiUsed).toBe(false);
    expect(result.items.some((item) => item.productId === thermos && item.matchLayer === 'vector')).toBe(true);
    expect(provider.calls).toHaveLength(0);
  });

  it('向量不可用时降级关键词层（不报错、不使用官方 API）', async () => {
    const thermos = await seedProduct('v2', '保温杯', { 'ru-RU': 'термос для воды' });
    await embeddingService.index({ productIds: [thermos], locales: LOCALES });
    embedder.setReady(false);
    const provider = new StubMarketplaceProvider({ platform: PLATFORM });

    const result = await makeSearchService({ provider }).search({
      query: 'термос',
      locale: 'ru-RU',
      limit: 5,
      categoryId,
    });
    expect(result.mode).toBe('keyword');
    expect(result.vectorAvailable).toBe(false);
    expect(result.items.some((item) => item.productId === thermos)).toBe(true);
    expect(result.items.every((item) => item.matchLayer === 'keyword')).toBe(true);
    expect(provider.calls).toHaveLength(0);
  });

  it('本地池为空时触发官方 API 兜底并回填商品池（含源语言译文行）', async () => {
    const provider = new StubMarketplaceProvider({
      platform: PLATFORM,
      seed: [officialItem('off1', '蓝牙耳机'), officialItem('off2', '蓝牙耳机 降噪版')],
    });

    const result = await makeSearchService({ provider }).search({
      query: '蓝牙耳机',
      locale: 'zh-CN',
      limit: 5,
      categoryId,
    });
    expect(result.officialApiUsed).toBe(true);
    expect(result.mode).toBe('official_api');
    expect(result.backfilled).toBe(2);
    expect(provider.calls).toHaveLength(1);
    expect(result.items[0]?.matchLayer).toBe('official_api');

    // 官方兜底写入的商品没有内部类目（官方 API 不提供），因此按 id 回读校验。
    const stored = await repositories.products.listByIds(result.items.map((item) => item.productId));
    expect(stored.length).toBe(2);
    const headphone = stored.find((item) => item.titleZh === '蓝牙耳机');
    expect(headphone).toBeTruthy();
    expect(headphone?.imageUrl).toBeNull();
    expect(headphone?.attributes).toEqual({});
    const zh = await repositories.productTranslations.get(headphone!.id, 'zh-CN');
    expect(zh?.title).toBe('蓝牙耳机');
    expect(zh?.contentHash).toBe(computeContentHash({ titleZh: '蓝牙耳机' }));
  });

  it('官方 API 失败时不抛出，返回降级结果并记录错误', async () => {
    const provider = new StubMarketplaceProvider({ platform: PLATFORM });
    provider.failNext(new MarketplaceProviderError('MARKETPLACE_NETWORK_ERROR', '模拟官方 API 不可用'));

    const result = await makeSearchService({ provider }).search({
      query: '不存在的商品xyz',
      locale: 'zh-CN',
      categoryId,
    });
    expect(result.officialApiUsed).toBe(true);
    expect(result.officialApiError).toContain('MARKETPLACE_NETWORK_ERROR');
    expect(result.backfilled).toBe(0);
    expect(result.items).toHaveLength(0);
  });

  it('allowOfficialFallback=false 时完全不调用官方 API', async () => {
    const provider = new StubMarketplaceProvider({ platform: PLATFORM, seed: [officialItem('off3', '蓝牙耳机')] });
    const result = await makeSearchService({ provider }).search({
      query: '蓝牙耳机',
      locale: 'zh-CN',
      categoryId,
      allowOfficialFallback: false,
    });
    expect(result.officialApiUsed).toBe(false);
    expect(result.mode).toBe('keyword');
    expect(result.items).toHaveLength(0);
    expect(provider.calls).toHaveLength(0);
  });

  it('本地命中少于 minLocalResults 时仍触发官方兜底', async () => {
    const local = await seedProduct('m1', '保温杯', { 'ru-RU': 'термос для воды' });
    await embeddingService.index({ productIds: [local], locales: LOCALES });
    const provider = new StubMarketplaceProvider({ platform: PLATFORM, seed: [officialItem('off4', '保温杯')] });

    const result = await makeSearchService({ provider, minLocalResults: 5 }).search({
      query: '保温杯',
      locale: 'ru-RU',
      limit: 5,
      categoryId,
    });
    expect(result.officialApiUsed).toBe(true);
    expect(result.mode).toBe('official_api');
    expect(provider.calls).toHaveLength(1);
  });

  it('bootstrap createSearchService 返回可用的分层检索用例', async () => {
    const catalog = buildCatalogUseCases({ env, repositories });
    expect(catalog.embeddingMode).toBe('http');
    const provider = new StubMarketplaceProvider({ platform: PLATFORM, seed: [officialItem('off5', '蓝牙耳机')] });
    const service = catalog.createSearchService({ platform: PLATFORM, provider });
    const result = await service.search({ query: '蓝牙耳机', locale: 'zh-CN', limit: 5, categoryId });
    expect(result.mode).toBe('official_api');
    expect(result.backfilled).toBe(1);
  });

  it('无结果且关闭官方兜底时返回空列表', async () => {
    const result = await makeSearchService({ officialFallback: false }).search({
      query: '不存在的商品xyz',
      locale: 'zh-CN',
      categoryId,
    });
    expect(result.items).toHaveLength(0);
    expect(result.mode).toBe('keyword');
  });
});
