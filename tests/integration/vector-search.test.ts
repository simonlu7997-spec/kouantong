/**
 * 集成测试：BGE-M3 三语向量索引与关键词降级（ARCH_SPEC Task 14）
 *
 * - 真实 PostgreSQL + pgvector（三语 HNSW 部分索引）；
 * - 主断言用可注入的 stub embedder（确定性 1024 维，无模型推理，快且稳）；
 * - 用专用商品类目隔离数据，避免与并行运行的其它测试文件互相污染；
 * - 真实 BGE-M3 容器冒烟：KTT_EMBEDDING_SMOKE=1 时启用（默认 skip）。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CatalogEmbeddingService,
  CatalogSearchService,
  EMBEDDING_DIMENSIONS,
  computeContentHash,
  deriveKeywords,
  systemClock,
  type AppLocale,
  type EmbeddingPort,
} from '../../packages/domain-catalog/src/index.ts';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildCatalogUseCases } from '../../apps/api/src/bootstrap/catalog.ts';
import {
  EmbeddingProviderError,
  HttpEmbeddingProvider,
  StubEmbeddingProvider,
} from '../../packages/adapters/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test', MARKETPLACE_PROVIDER: 'stub', DEEPSEEK_TRANSLATE_PROVIDER: 'stub' });
const ID_PREFIX = 'it14-';
const CATEGORY_CODE = 'it14-vector';
const PLATFORM = '1688' as const;
const LOCALES: AppLocale[] = ['zh-CN', 'ru-RU', 'kk-KZ'];

let context: DbContext;
let repositories: Repositories;
let embedder: StubEmbeddingProvider;
let embeddingService: CatalogEmbeddingService;
let categoryId: string;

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

async function embeddingCountFor(productIds: string[]): Promise<number> {
  const result = await context.pool.query(
    'SELECT count(*)::int AS n FROM product_translations WHERE product_id = ANY($1::uuid[]) AND embedding IS NOT NULL',
    [productIds],
  );
  return result.rows[0].n as number;
}

function makeSearchService(): CatalogSearchService {
  return new CatalogSearchService({
    search: repositories.catalogSearch,
    products: repositories.products,
    translations: repositories.productTranslations,
    embeddings: embeddingService,
    clock: systemClock,
  });
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-vector-search' });
  repositories = createRepositories(context.db);
  categoryId = (await repositories.productCategories.ensure({ code: CATEGORY_CODE, nameZh: '集成测试-向量' })).id;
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

describe('CatalogEmbeddingService（三语向量索引）', () => {
  it('bootstrap 装配 http 向量 Provider（构造期不发起网络请求）', () => {
    const catalog = buildCatalogUseCases({ env, repositories });
    expect(catalog.embeddingMode).toBe('http');
    expect(catalog.embeddingModel).toBe(env.EMBEDDING_MODEL);
  });

  it('补齐源语言行并写入三语 1024 维向量', async () => {
    const id = await seedProduct('a', '保温杯', { 'ru-RU': 'термос', 'kk-KZ': 'термос' });
    const summary = await embeddingService.index({ productIds: [id] });
    expect(summary.embedded).toBe(3);
    expect(summary.failed).toBe(0);
    expect(await embeddingCountFor([id])).toBe(3);

    const zh = await repositories.productTranslations.get(id, 'zh-CN');
    expect(zh?.title).toBe('保温杯');
    expect(zh?.embeddingModel).toBe('stub-bge-m3');
    expect(zh?.contentHash).toBe(computeContentHash({ titleZh: '保温杯' }));
  });

  it('content_hash 变化时旧向量置空并按需重算', async () => {
    const id = await seedProduct('b', '保温杯', { 'ru-RU': 'термос' });
    await embeddingService.index({ productIds: [id], locales: ['ru-RU'] });
    expect(await embeddingCountFor([id])).toBe(1);

    await repositories.productTranslations.upsert({
      productId: id,
      locale: 'ru-RU',
      title: 'термос для воды',
      description: null,
      keywords: deriveKeywords('термос для воды'),
      translationModel: 'stub-translate',
      contentHash: computeContentHash({ titleZh: '保温杯' }),
    });
    expect(await embeddingCountFor([id])).toBe(0);

    const summary = await embeddingService.index({ productIds: [id], locales: ['ru-RU'] });
    expect(summary.embedded).toBe(1);
    expect(await embeddingCountFor([id])).toBe(1);
  });

  it('force=true 可对已有向量的行全量重算', async () => {
    const id = await seedProduct('c', '充电宝', { 'ru-RU': 'повербанк' });
    await embeddingService.index({ productIds: [id], locales: ['ru-RU'] });
    const forced = await embeddingService.index({ productIds: [id], locales: ['ru-RU'], force: true });
    expect(forced.embedded).toBe(1);
  });

  it('向量服务不可用时 index 记录 failed 且不抛错；恢复后补齐', async () => {
    const id = await seedProduct('d', '羊毛手套', { 'ru-RU': 'шерстяные перчатки' });
    embedder.failNext(new EmbeddingProviderError('EMBEDDING_UNAVAILABLE', '模拟向量服务不可用'));
    const failedRun = await embeddingService.index({ productIds: [id], locales: ['ru-RU'] });
    expect(failedRun.failed).toBe(1);
    expect(failedRun.embedded).toBe(0);
    expect(await embeddingCountFor([id])).toBe(0);

    const recovered = await embeddingService.index({ productIds: [id], locales: ['ru-RU'] });
    expect(recovered.embedded).toBe(1);
    expect(await embeddingCountFor([id])).toBe(1);
  });

  it('embedQuery 在维度不符或不可用时返回 null（供上层降级）', async () => {
    const badPort: EmbeddingPort = {
      async embed() {
        return [new Array(512).fill(0.5)];
      },
      async health() {
        return { model: 'BAAI/bge-m3', dimensions: 1024, ready: true };
      },
    };
    const badService = new CatalogEmbeddingService({
      products: repositories.products,
      translations: repositories.productTranslations,
      embedder: badPort,
      clock: systemClock,
      embeddingModel: 'bad',
    });
    expect(await badService.embedQuery({ locale: 'ru-RU', text: 'термос' })).toBeNull();

    embedder.setReady(false);
    expect(await embeddingService.embedQuery({ locale: 'ru-RU', text: 'термос' })).toBeNull();
  });
});

describe('CatalogSearchService 向量层与关键词降级', () => {
  it('向量可用时按相似度返回（ru-RU）', async () => {
    const thermos = await seedProduct('s1', '保温杯', { 'ru-RU': 'термос для воды' });
    const gloves = await seedProduct('s2', '羊毛手套', { 'ru-RU': 'шерстяные перчатки' });
    const powerbank = await seedProduct('s3', '充电宝', { 'ru-RU': 'повербанк' });
    await embeddingService.index({ productIds: [thermos, gloves, powerbank], locales: LOCALES });

    const result = await makeSearchService().search({
      query: 'термос',
      locale: 'ru-RU',
      limit: 5,
      categoryId,
    });
    expect(result.vectorAvailable).toBe(true);
    expect(result.mode).toBe('vector');
    expect(result.items[0]?.matchLayer).toBe('vector');
    // 类目已隔离；只有与查询相似度超过阈值的商品返回（термос 命中，其余两个低于阈值被过滤）。
    expect(result.items[0]?.productId).toBe(thermos);
    expect(result.items.map((item) => item.productId)).not.toContain(gloves);
    expect(result.items.map((item) => item.productId)).not.toContain(powerbank);
  });

  it('向量不可用时降级关键词检索，不整体报错', async () => {
    const thermos = await seedProduct('k1', '保温杯', { 'ru-RU': 'термос для воды' });
    await embeddingService.index({ productIds: [thermos], locales: LOCALES });
    embedder.setReady(false);

    const result = await makeSearchService().search({
      query: 'термос',
      locale: 'ru-RU',
      limit: 5,
      categoryId,
    });
    expect(result.mode).toBe('keyword');
    expect(result.vectorAvailable).toBe(false);
    expect(result.items.some((item) => item.productId === thermos)).toBe(true);
    expect(result.items.every((item) => item.matchLayer === 'keyword')).toBe(true);
  });

  it('无命中时返回空列表且不抛错', async () => {
    const id = await seedProduct('e1', '保温杯', { 'ru-RU': 'термос' });
    await embeddingService.index({ productIds: [id], locales: LOCALES });
    const result = await makeSearchService().search({
      query: '不存在的商品xyz123',
      locale: 'zh-CN',
      categoryId,
    });
    expect(result.items).toHaveLength(0);
    expect(result.mode).toBe('keyword');
  });
});

describe('真实 BGE-M3 容器冒烟（KTT_EMBEDDING_SMOKE=1）', () => {
  it.skipIf(process.env.KTT_EMBEDDING_SMOKE !== '1')('真实模型返回 1024 维并可用于向量检索', async () => {
    const provider = new HttpEmbeddingProvider({
      baseUrl: env.EMBEDDING_BASE_URL,
      model: env.EMBEDDING_MODEL,
      dimensions: env.EMBEDDING_DIM,
      timeoutMs: 30000,
    });
    const health = await provider.health();
    expect(health.ready).toBe(true);
    const vectors = await provider.embed({ locale: 'ru-RU', texts: ['термос', 'шерстяные перчатки'] });
    expect(vectors).toHaveLength(2);
    expect(vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(vectors[0]?.every((value) => Number.isFinite(value))).toBe(true);

    const realService = new CatalogEmbeddingService({
      products: repositories.products,
      translations: repositories.productTranslations,
      embedder: provider,
      clock: systemClock,
      embeddingModel: env.EMBEDDING_MODEL,
    });
    const id = await seedProduct('real', '保温杯', { 'ru-RU': 'термос для воды' });
    const summary = await realService.index({ productIds: [id], locales: ['ru-RU'] });
    expect(summary.embedded).toBe(1);
    const service = new CatalogSearchService({
      search: repositories.catalogSearch,
      products: repositories.products,
      translations: repositories.productTranslations,
      embeddings: realService,
      clock: systemClock,
    });
    const result = await service.search({ query: 'термос', locale: 'ru-RU', limit: 3, categoryId });
    expect(result.vectorAvailable).toBe(true);
    expect(result.items[0]?.productId).toBe(id);
  });
});
