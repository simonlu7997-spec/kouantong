/**
 * 集成测试：商户语义检索影子差异聚合（Phase 4）。
 *
 * 覆盖：
 *  - analytics_events 中 merchant_search_shadow 记录按 diffKind / domain / locale 聚合；
 *  - 比率口径：legacyNameRate / correctedRate / unchangedRate / degradedRate / hardFilterRetainedRate；
 *  - 区间边界（同日、跨日）；
 *  - 聚合结果只含枚举与计数，不含原文/商户名/价格/地址/坐标。
 *
 * 使用真实 PostgreSQL（docker compose up -d postgres）；测试数据结束清理。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
const DAY = '2026-11-24';

let context: DbContext;
let repositories: Repositories;
const createdEventIds: string[] = [];

function eventAt(hour: number): Date {
  return new Date(DAY + 'T' + String(hour).padStart(2, '0') + ':00:00.000Z');
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 2, applicationName: 'ktt-it-merchant-shadow' });
  repositories = createRepositories(context.db);
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (context) {
    if (createdEventIds.length > 0) {
      await context.pool.query('DELETE FROM analytics_events WHERE event_id = ANY($1::uuid[])', [createdEventIds]);
    }
    await context.close();
  }
});

describe('商户语义检索影子聚合', () => {
  it('按 diffKind 聚合，并给出修正率与保留率', async () => {
    const rows = [
      { diffKind: 'name_to_category', domain: 'restaurant', locale: 'zh-CN', legacyName: true, hardFilterKeys: [], hour: 9 },
      { diffKind: 'name_to_offering', domain: 'restaurant', locale: 'ru-RU', legacyName: true, hardFilterKeys: [], hour: 10 },
      { diffKind: 'name_to_attribute', domain: 'leisure', locale: 'kk-KZ', legacyName: true, hardFilterKeys: ['partySize', 'privateRoom'], hour: 11 },
      { diffKind: 'unchanged_name', domain: 'leisure', locale: 'zh-CN', legacyName: true, hardFilterKeys: [], hour: 12 },
      { diffKind: 'new_no_match', domain: 'hotel', locale: 'zh-CN', legacyName: false, hardFilterKeys: [], hour: 13 },
    ];

    for (const row of rows) {
      const eventId = randomUUID();
      createdEventIds.push(eventId);
      await repositories.analyticsEvents.insertBatch([
        {
          eventId,
          visitorId: null,
          // session_id 是 NOT NULL：影子记录与既有 xiaoerShadow 一样以会话 UUID 作为关联键。
          sessionId: '00000000-0000-4000-8000-000000000000',
          eventName: 'merchant_search_shadow',
          channel: 'h5',
          locale: row.locale as 'zh-CN' | 'ru-RU' | 'kk-KZ',
          merchantId: null,
          businessOrderId: null,
          properties: {
            conversationId: '00000000-0000-4000-8000-000000000000',
            intent: row.domain === 'hotel' ? 'find_hotel' : row.domain === 'restaurant' ? 'find_food' : 'find_leisure',
            locale: row.locale,
            domain: row.domain,
            legacy: { treatedAsMerchantName: row.legacyName, queryLength: 4 },
            semantic: {
              entityTypes: [],
              categoryCodes: [],
              offeringTermCount: 0,
              hardFilterKeys: row.hardFilterKeys,
              consumedQuery: true,
              degraded: false,
            },
            diffKind: row.diffKind,
          },
          occurredAt: eventAt(row.hour),
        },
      ]);
    }

    const summary = await repositories.merchantSearchShadow.summarize(DAY, DAY);
    expect(summary.total).toBe(5);
    expect(summary.byDiffKind.find((item) => item.key === 'name_to_category')?.count).toBe(1);
    expect(summary.byDiffKind.find((item) => item.key === 'unchanged_name')?.count).toBe(1);
    expect(summary.byDomain.find((item) => item.key === 'restaurant')?.count).toBe(2);
    expect(summary.byLocale.find((item) => item.key === 'zh-CN')?.count).toBe(3);
    // 4 条 legacy 当店名 / 5 条总数
    expect(summary.legacyNameRate).toBe(0.8);
    // 3 条修正（category/offering/attribute）/ 5
    expect(summary.correctedRate).toBe(0.6);
    expect(summary.unchangedRate).toBe(0.2);
    expect(summary.degradedRate).toBe(0);
    // 1 条带硬条件 / 5
    expect(summary.hardFilterRetainedRate).toBe(0.2);
  });

  it('区间之外不参与聚合', async () => {
    const summary = await repositories.merchantSearchShadow.summarize('2026-11-01', '2026-11-02');
    expect(summary.total).toBe(0);
    expect(summary.byDiffKind).toEqual([]);
    expect(summary.legacyNameRate).toBe(0);
  });
});
