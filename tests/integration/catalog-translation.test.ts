/**
 * 集成测试：DeepSeek 批量翻译、content_hash 去重与失败保留旧版本
 * （ARCH_SPEC Task 13 / §6.3 规则 4）
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CatalogTranslationService,
  computeContentHash,
  systemClock,
} from '../../packages/domain-catalog/src/index.ts';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildCatalogUseCases } from '../../apps/api/src/bootstrap/catalog.ts';
import { DeepSeekProviderError, StubDeepSeekTranslator } from '../../packages/adapters/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test', MARKETPLACE_PROVIDER: 'stub', DEEPSEEK_TRANSLATE_PROVIDER: 'stub' });
const ID_PREFIX = 'it13-';
const PLATFORM = '1688' as const;

let context: DbContext;
let repositories: Repositories;
let translator: StubDeepSeekTranslator;
let service: CatalogTranslationService;

async function upsertProduct(suffix: string, title: string): Promise<string> {
  const result = await repositories.products.upsert({
    sourcePlatform: PLATFORM,
    sourceProductId: ID_PREFIX + suffix,
    titleZh: title,
    sourceUrl: 'https://detail.1688.com/offer/' + ID_PREFIX + suffix,
    minPriceFen: 500,
    maxPriceFen: 800,
  });
  return result.record.id;
}

async function cleanup(): Promise<void> {
  await context.pool.query('DELETE FROM products WHERE source_product_id LIKE $1', [ID_PREFIX + '%']);
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-catalog-translation' });
  repositories = createRepositories(context.db);
  translator = new StubDeepSeekTranslator();
  service = new CatalogTranslationService({
    products: repositories.products,
    translations: repositories.productTranslations,
    translator,
    clock: systemClock,
    translationModel: 'stub-translate',
  });
  await context.pool.query('SELECT 1');
});

beforeEach(async () => {
  await cleanup();
  translator.clearBlank();
});

afterAll(async () => {
  await cleanup();
  await context.close();
});

describe('CatalogTranslationService（stub 翻译）', () => {
  it('bootstrap 默认装配 stub 翻译 Provider', () => {
    const catalog = buildCatalogUseCases({ env, repositories });
    expect(catalog.translatorMode).toBe('stub');
    expect(catalog.translatorModel).toBe('stub-translate');
  });

  it('按 batchSize 批量翻译并写入三语内容与 content_hash', async () => {
    const id1 = await upsertProduct('1', '保温杯');
    const id2 = await upsertProduct('2', '羊毛手套');
    const id3 = await upsertProduct('3', '充电宝');
    const summary = await service.translate({ productIds: [id1, id2, id3], locales: ['ru-RU', 'kk-KZ'], batchSize: 2 });

    expect(summary.translated).toBe(6);
    expect(summary.skipped).toBe(0);
    expect(summary.batches).toBe(4); // 每种语言 ceil(3/2) = 2 批
    expect(translator.calls).toHaveLength(4);

    const ru1 = await repositories.productTranslations.get(id1, 'ru-RU');
    expect(ru1?.title).toBe('[RU] 保温杯');
    expect(ru1?.contentHash).toBe(computeContentHash({ titleZh: '保温杯' }));
    expect(ru1?.keywords.length).toBeGreaterThan(0);
    expect(ru1?.translationModel).toBe('stub-translate');
    const kk3 = await repositories.productTranslations.get(id3, 'kk-KZ');
    expect(kk3?.title).toBe('[KK] 充电宝');
  });

  it('content_hash 未变时跳过重译（不调用翻译、不写库）', async () => {
    const id1 = await upsertProduct('1', '保温杯');
    await service.translate({ productIds: [id1], locales: ['ru-RU'] });
    const callsAfterFirst = translator.calls.length;
    const before = await repositories.productTranslations.get(id1, 'ru-RU');

    const second = await service.translate({ productIds: [id1], locales: ['ru-RU'] });
    expect(second.translated).toBe(0);
    expect(second.skipped).toBe(1);
    expect(translator.calls.length).toBe(callsAfterFirst);
    const after = await repositories.productTranslations.get(id1, 'ru-RU');
    expect(after?.updatedAt.getTime()).toBe(before?.updatedAt.getTime());
  });

  it('源内容变化后重译并覆盖旧译文', async () => {
    const id1 = await upsertProduct('1', '保温杯');
    await service.translate({ productIds: [id1], locales: ['ru-RU'] });
    await upsertProduct('1', '不锈钢保温杯');
    const summary = await service.translate({ productIds: [id1], locales: ['ru-RU'] });
    expect(summary.translated).toBe(1);
    const row = await repositories.productTranslations.get(id1, 'ru-RU');
    expect(row?.title).toBe('[RU] 不锈钢保温杯');
    expect(row?.contentHash).toBe(computeContentHash({ titleZh: '不锈钢保温杯' }));
  });

  it('翻译失败保留旧版本，绝不写入空值或半成品', async () => {
    const id1 = await upsertProduct('1', '保温杯');
    await service.translate({ productIds: [id1], locales: ['ru-RU'] });
    const before = await repositories.productTranslations.get(id1, 'ru-RU');

    translator.failNext(new DeepSeekProviderError('DEEPSEEK_NETWORK_ERROR', '模拟 DeepSeek 不可用'));
    const summary = await service.translate({ productIds: [id1], locales: ['ru-RU'], force: true });
    expect(summary.failed).toBe(1);
    expect(summary.translated).toBe(0);

    const after = await repositories.productTranslations.get(id1, 'ru-RU');
    expect(after?.title).toBe(before?.title);
    expect(after?.title.trim()).not.toBe('');
    expect(after?.contentHash).toBe(before?.contentHash);
  });

  it('返回不完整（空白译文）时整批拒绝，旧版本保持不变', async () => {
    const id1 = await upsertProduct('1', '保温杯');
    await service.translate({ productIds: [id1], locales: ['ru-RU'] });
    const before = await repositories.productTranslations.get(id1, 'ru-RU');

    translator.blankFor([id1]);
    const summary = await service.translate({ productIds: [id1], locales: ['ru-RU'], force: true });
    expect(summary.failed).toBe(1);
    expect(summary.translated).toBe(0);

    const after = await repositories.productTranslations.get(id1, 'ru-RU');
    expect(after?.title).toBe(before?.title);
    expect(after?.title.trim()).not.toBe('');
  });

  it('force=true 可对未变内容强制重译', async () => {
    const id1 = await upsertProduct('1', '保温杯');
    await service.translate({ productIds: [id1], locales: ['kk-KZ'] });
    const forced = await service.translate({ productIds: [id1], locales: ['kk-KZ'], force: true });
    expect(forced.translated).toBe(1);
    expect(forced.skipped).toBe(0);
  });
});
