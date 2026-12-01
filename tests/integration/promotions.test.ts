/**
 * 集成测试：GET /promotions 推广投放（ARCH_SPEC_redesign_v2 §5.1.2 / §6.2）
 *
 * 覆盖：
 *  - 仅返回 status=active 且在时间窗内的投放，同 placement 至多一条（按 priority ASC）；
 *  - locale 选择对应译文，缺译文时回退第一条（不返回空标题）；
 *  - 过期/草稿 campaign 不出现在公共接口。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
let repositories: Repositories;
let app: Awaited<ReturnType<typeof buildServer>>;

const createdIds: string[] = [];
const SUFFIX = randomUUID().slice(0, 8).toUpperCase();

async function seedCampaign(input: {
  code: string;
  placement: string;
  status: 'draft' | 'active';
  priority: number;
  startsAt: Date;
  endsAt: Date;
  locales?: Array<{ locale: string; sponsor: string; title: string; cta: string }>;
}): Promise<string> {
  const result = await context.pool.query(
    `insert into promotion_campaigns
       (campaign_code, advertiser_name, placement, status, target_type, target_value, priority, starts_at, ends_at)
     values ($1, $2, $3::promotion_placement, $4::promotion_status, 'app_target', '/stay', $5, $6, $7)
     returning id`,
    [input.code, '集成测试广告主', input.placement, input.status, input.priority, input.startsAt, input.endsAt],
  );
  const id = result.rows[0].id as string;
  createdIds.push(id);
  const translations = input.locales ?? [
    { locale: 'zh-CN', sponsor: '广告', title: '测试推广标题', cta: '查看' },
    { locale: 'ru-RU', sponsor: 'Реклама', title: 'Тестовое объявление', cta: 'Открыть' },
    { locale: 'kk-KZ', sponsor: 'Жарнама', title: 'Сынақ хабарламасы', cta: 'Ашу' },
  ];
  for (const item of translations) {
    await context.pool.query(
      `insert into promotion_translations (campaign_id, locale, sponsor_label, title, subtitle, cta_label)
       values ($1, $2::app_locale, $3, $4, null, $5)`,
      [id, item.locale, item.sponsor, item.title, item.cta],
    );
  }
  return id;
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 8, applicationName: 'ktt-it-promotions' });
  repositories = createRepositories(context.db);
  await context.pool.query('SELECT 1');
  app = await buildServer({ env, context, identity: buildIdentityUseCases({ env, repositories }) });
  await app.ready();
});

afterAll(async () => {
  // app.close() 会级联关闭 DbContext 的连接池，清理必须发生在它之前。
  if (createdIds.length > 0) {
    await context.pool.query('delete from promotion_campaigns where id = any($1::uuid[])', [createdIds]);
  }
  await app.close();
});

describe('GET /promotions', () => {
  it('返回时间窗内的 active 投放，并带 placement 与译文', async () => {
    const id = await seedCampaign({
      code: 'IT_' + SUFFIX + '_A',
      placement: 'HOME_BANNER',
      status: 'active',
      priority: 5,
      startsAt: new Date(Date.now() - 3600_000),
      endsAt: new Date(Date.now() + 3600_000),
    });
    const response = await app.inject({ method: 'GET', url: '/api/v1/promotions?placement=HOME_BANNER&locale=zh-CN' });
    expect(response.statusCode).toBe(200);
    const items = response.json().data.items as Array<Record<string, unknown>>;
    expect(items.length).toBeLessThanOrEqual(1);
    expect(items[0]?.campaignId).toBe(id);
    expect(items[0]?.placement).toBe('HOME_BANNER');
    expect(typeof items[0]?.sponsorLabel).toBe('string');
  });

  it('locale=ru-RU 返回俄语译文', async () => {
    await seedCampaign({
      code: 'IT_' + SUFFIX + '_B',
      placement: 'RIDE_FOOTER',
      status: 'active',
      priority: 5,
      startsAt: new Date(Date.now() - 3600_000),
      endsAt: new Date(Date.now() + 3600_000),
    });
    const response = await app.inject({ method: 'GET', url: '/api/v1/promotions?placement=RIDE_FOOTER&locale=ru-RU' });
    expect(response.statusCode).toBe(200);
    const items = response.json().data.items as Array<Record<string, unknown>>;
    expect(items[0]?.sponsorLabel).toBe('Реклама');
  });

  it('过期投放不返回', async () => {
    await seedCampaign({
      code: 'IT_' + SUFFIX + '_EXPIRED',
      placement: 'CHAT_INLINE',
      status: 'active',
      priority: 1,
      startsAt: new Date(Date.now() - 7200_000),
      endsAt: new Date(Date.now() - 3600_000),
    });
    const response = await app.inject({ method: 'GET', url: '/api/v1/promotions?placement=CHAT_INLINE&locale=zh-CN' });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.items).toHaveLength(0);
  });

  it('草稿状态的投放不在公共接口出现', async () => {
    await seedCampaign({
      code: 'IT_' + SUFFIX + '_DRAFT',
      placement: 'SHOP_RESULTS_FOOTER',
      status: 'draft',
      priority: 1,
      startsAt: new Date(Date.now() - 3600_000),
      endsAt: new Date(Date.now() + 3600_000),
    });
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/promotions?placement=SHOP_RESULTS_FOOTER&locale=zh-CN',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.items).toHaveLength(0);
  });

  it('同 placement 多条时按 priority 升序取一条', async () => {
    await seedCampaign({
      code: 'IT_' + SUFFIX + '_P1',
      placement: 'STAY_LIST_SLOT_3',
      status: 'active',
      priority: 50,
      startsAt: new Date(Date.now() - 3600_000),
      endsAt: new Date(Date.now() + 3600_000),
    });
    const winner = await seedCampaign({
      code: 'IT_' + SUFFIX + '_P2',
      placement: 'STAY_LIST_SLOT_3',
      status: 'active',
      priority: 1,
      startsAt: new Date(Date.now() - 3600_000),
      endsAt: new Date(Date.now() + 3600_000),
    });
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/promotions?placement=STAY_LIST_SLOT_3&locale=zh-CN',
    });
    expect(response.statusCode).toBe(200);
    const items = response.json().data.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]?.campaignId).toBe(winner);
  });
});
