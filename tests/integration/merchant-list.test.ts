/**
 * 集成测试：GET /merchants 结构化过滤与分页（P2-2）
 *
 * 覆盖：
 *  - openNow / priceBand / halal / parkingTag 过滤在 SQL 完成、分页之前；
 *  - 过滤条件跨分页边界时每页仍是过滤后的满页，nextCursor 语义正确；
 *  - 列表翻译走单条批量查询（消除 N+1）。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import {
  MerchantQueryService,
  type MerchantRepositoryPort,
} from '../../packages/domain-merchant/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
let repositories: Repositories;
const createdIds: string[] = [];
const UNIQUE_TAG = 'p2tag-' + randomUUID().slice(0, 8);

interface Seed {
  key: string;
  priceBand: 'budget' | 'mid' | 'premium';
  halal: boolean;
  tags: string[];
  openNow: boolean;
}

const SEEDS: Seed[] = [
  { key: 'm1', priceBand: 'premium', halal: true, tags: [UNIQUE_TAG], openNow: true },
  { key: 'm2', priceBand: 'premium', halal: false, tags: [UNIQUE_TAG], openNow: false },
  { key: 'm4', priceBand: 'premium', halal: true, tags: [UNIQUE_TAG], openNow: true },
  { key: 'm5', priceBand: 'premium', halal: true, tags: [UNIQUE_TAG], openNow: true },
  { key: 'm6', priceBand: 'budget', halal: true, tags: [UNIQUE_TAG], openNow: true },
  { key: 'm3', priceBand: 'budget', halal: true, tags: ['other-tag'], openNow: true },
];

class CountingMerchantRepository implements MerchantRepositoryPort {
  listTranslationsCalls = 0;
  listTranslationsForCalls = 0;

  constructor(private readonly inner: MerchantRepositoryPort) {}

  findById(id: string) {
    return this.inner.findById(id);
  }
  list(filter: Parameters<MerchantRepositoryPort['list']>[0]) {
    return this.inner.list(filter);
  }
  create(input: Parameters<MerchantRepositoryPort['create']>[0]) {
    return this.inner.create(input);
  }
  updateOptimistic(...args: Parameters<MerchantRepositoryPort['updateOptimistic']>) {
    return this.inner.updateOptimistic(...args);
  }
  archive(...args: Parameters<MerchantRepositoryPort['archive']>) {
    return this.inner.archive(...args);
  }
  listTranslations(merchantId: string) {
    this.listTranslationsCalls += 1;
    return this.inner.listTranslations(merchantId);
  }
  listTranslationsFor(merchantIds: string[]) {
    this.listTranslationsForCalls += 1;
    return this.inner.listTranslationsFor(merchantIds);
  }
  upsertTranslations(...args: Parameters<MerchantRepositoryPort['upsertTranslations']>) {
    return this.inner.upsertTranslations(...args);
  }
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-merchant-list' });
  repositories = createRepositories(context.db);
  await context.pool.query('SELECT 1');
  for (const seed of SEEDS) {
    const merchant = await repositories.merchants.create({
      category: 'restaurant',
      legalName: seed.key + '-legal',
      displayName: seed.key + '-display',
      addressText: 'addr',
      priceBand: seed.priceBand,
      halal: seed.halal,
      parkingTags: seed.tags,
      businessHours: { openNow: seed.openNow },
      status: 'active',
      verificationStatus: 'active',
    });
    createdIds.push(merchant.id);
    await repositories.merchants.upsertTranslations(merchant.id, [
      { locale: 'zh-CN', displayName: seed.key + '中文', summary: 's', addressText: 'a', notices: null },
    ]);
  }
});

afterAll(async () => {
  if (createdIds.length > 0) {
    await context.pool.query('DELETE FROM merchants WHERE id = ANY($1::uuid[])', [createdIds]);
  }
  await context.close();
});

function service(repo: MerchantRepositoryPort): MerchantQueryService {
  return new MerchantQueryService({ merchants: repo, offerings: repositories.offerings });
}

describe('GET /merchants 结构化过滤（P2-2）', () => {
  it('openNow/priceBand/halal/parkingTag 组合过滤在分页前生效', async () => {
    const svc = service(repositories.merchants);
    const withoutOpenNow = await svc.list({
      category: 'restaurant',
      locale: 'zh-CN',
      parkingTag: UNIQUE_TAG,
      priceBand: 'premium',
      halal: true,
    });
    expect(withoutOpenNow.items.map((i) => i.merchantId).sort()).toEqual([createdIds[0], createdIds[2], createdIds[3]].sort());

    const withOpenNow = await svc.list({
      category: 'restaurant',
      locale: 'zh-CN',
      parkingTag: UNIQUE_TAG,
      priceBand: 'premium',
      halal: true,
      openNow: true,
    });
    const ids = withOpenNow.items.map((i) => i.merchantId);
    expect(ids).toHaveLength(3);
    expect(ids).not.toContain(createdIds[1]); // m2 关门，被真实过滤
    for (const item of withOpenNow.items) expect(item.openNow).toBe(true);
  });

  it('parkingTag 不匹配的商家被排除', async () => {
    const svc = service(repositories.merchants);
    const page = await svc.list({ category: 'restaurant', locale: 'zh-CN', parkingTag: 'other-tag' });
    expect(page.items.map((i) => i.merchantId)).toEqual([createdIds[5]]);
  });

  it('过滤跨分页边界：每页都是过滤后的满页，nextCursor 连续', async () => {
    const svc = service(repositories.merchants);
    const filter = {
      category: 'restaurant' as const,
      locale: 'zh-CN' as const,
      parkingTag: UNIQUE_TAG,
      priceBand: 'premium' as const,
      halal: true as const,
      openNow: true as const,
      pageSize: 2,
    };
    const first = await svc.list(filter);
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await svc.list({ ...filter, cursor: first.nextCursor });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items].map((i) => i.merchantId).sort();
    expect(all).toEqual([createdIds[0], createdIds[2], createdIds[3]].sort());
    for (const item of [...first.items, ...second.items]) {
      expect(item.priceBand).toBe('premium');
      expect(item.halal).toBe(true);
      expect(item.openNow).toBe(true);
      expect(item.parkingTags).toContain(UNIQUE_TAG);
    }
  });

  it('列表翻译使用单条批量查询（无 N+1）', async () => {
    const counting = new CountingMerchantRepository(repositories.merchants);
    const svc = service(counting);
    await svc.list({ category: 'restaurant', locale: 'zh-CN', parkingTag: UNIQUE_TAG, pageSize: 5 });
    expect(counting.listTranslationsCalls).toBe(0);
    expect(counting.listTranslationsForCalls).toBe(1);
  });
});

/**
 * Task 32 / §4.4：GET /merchants 可选 query —— ILIKE 大小写不敏感「字面包含」，
 * 命中 merchants.display_name / legal_name 与 merchant_translations(zh-CN|ru-RU|kk-KZ).display_name。
 */
describe('Task 32 GET /merchants 可选 query（名称关键词硬资格）', () => {
  const kwIds: string[] = [];
  const KW_TAG = 'kw32-' + randomUUID().slice(0, 8);
  let horgosZhId = '';
  let horgosRuKkId = '';
  let percentId = '';
  let underscoreId = '';
  let suspendedId = '';

  beforeAll(async () => {
    const seed = async (
      category: 'hotel' | 'restaurant',
      displayName: string,
      legalName: string,
      status: 'active' | 'suspended',
      translations: Array<{ locale: 'zh-CN' | 'ru-RU' | 'kk-KZ'; displayName: string }>,
    ): Promise<string> => {
      const merchant = await repositories.merchants.create({
        category,
        legalName,
        displayName,
        addressText: 'addr',
        parkingTags: [KW_TAG],
        businessHours: { openNow: true },
        status: 'active',
        verificationStatus: 'active',
      });
      kwIds.push(merchant.id);
      if (translations.length > 0) {
        await repositories.merchants.upsertTranslations(
          merchant.id,
          translations.map((item) => ({
            locale: item.locale,
            displayName: item.displayName,
            summary: '摘要',
            addressText: 'addr',
            notices: null,
          })),
        );
      }
      if (status !== 'active') {
        await context.pool.query('UPDATE merchants SET status = $2::record_status WHERE id = $1::uuid', [merchant.id, status]);
      }
      return merchant.id;
    };

    horgosZhId = await seed('hotel', '霍尔果斯口岸国际酒店', 'Horgos Port Hotel', 'active', [
      { locale: 'zh-CN', displayName: '霍尔果斯口岸国际酒店' },
    ]);
    horgosRuKkId = await seed('hotel', 'Гостиница Хоргос', 'Horgos Inn', 'active', [
      { locale: 'ru-RU', displayName: 'Гостиница Хоргос' },
      { locale: 'kk-KZ', displayName: 'Хоргос қонақ үйі' },
    ]);
    percentId = await seed('restaurant', '折扣%烤肉店', 'literal-percent', 'active', []);
    underscoreId = await seed('restaurant', 'A_B 快餐', 'literal-underscore', 'active', []);
    suspendedId = await seed('hotel', '停业口岸酒店', 'inactive-horgos', 'suspended', [
      { locale: 'zh-CN', displayName: '停业口岸酒店' },
    ]);
  });

  afterAll(async () => {
    if (kwIds.length > 0) {
      await context.pool.query('DELETE FROM merchants WHERE id = ANY($1::uuid[])', [kwIds]);
    }
  });

  const search = (query?: string, category: 'hotel' | 'restaurant' = 'hotel') =>
    service(repositories.merchants).list({
      category,
      locale: 'zh-CN',
      parkingTag: KW_TAG,
      ...(query !== undefined ? { query } : {}),
    });

  it('三语命中：中文原文、俄文/哈文译文（大小写不敏感）', async () => {
    const zh = await search('口岸', 'hotel');
    expect(zh.items.map((item) => item.merchantId)).toEqual([horgosZhId]);
    const ru = await search('Хоргос', 'hotel');
    expect(ru.items.map((item) => item.merchantId)).toEqual([horgosRuKkId]);
    const lower = await search('хоргос', 'hotel');
    expect(lower.items.map((item) => item.merchantId)).toEqual([horgosRuKkId]);
  });

  it('多译文同时命中同一商户只出现一次（EXISTS 去重）', async () => {
    const page = await search('Хоргос', 'hotel');
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.merchantId).toBe(horgosRuKkId);
  });

  it('legal_name 参与命中；status != active 的商户被硬过滤排除', async () => {
    const byLegal = await search('horgos port', 'hotel');
    expect(byLegal.items.map((item) => item.merchantId)).toEqual([horgosZhId]);
    const withSuspended = await search('口岸', 'hotel');
    expect(withSuspended.items.map((item) => item.merchantId)).not.toContain(suspendedId);
    expect(withSuspended.items.map((item) => item.merchantId)).not.toContain('停业');
  });

  it('% 与 _ 按字面量匹配，不作为 SQL 通配模式', async () => {
    const percent = await search('%', 'restaurant');
    expect(percent.items.map((item) => item.merchantId)).toEqual([percentId]);
    const underscore = await search('_', 'restaurant');
    expect(underscore.items.map((item) => item.merchantId)).toEqual([underscoreId]);
    const literal = await search('A_', 'restaurant');
    expect(literal.items.map((item) => item.merchantId)).toEqual([underscoreId]);
  });

  it('零命中即空集合（不降级为全品类）', async () => {
    const none = await search('绝不存在的商户名-' + randomUUID(), 'hotel');
    expect(none.items).toEqual([]);
    expect(none.nextCursor).toBeNull();
  });

  it('query 缺省保持既有全品类浏览（向后兼容）', async () => {
    const all = await search(undefined, 'hotel');
    const ids = all.items.map((item) => item.merchantId);
    expect(ids).toContain(horgosZhId);
    expect(ids).toContain(horgosRuKkId);
    expect(all.items.length).toBeGreaterThanOrEqual(2);
  });
});
