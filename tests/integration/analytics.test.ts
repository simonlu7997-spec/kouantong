/**
 * 集成测试：埋点批量接收、日聚合、漏斗与运营/商家看板（ARCH_SPEC Task 23 / §7.3 / §7.4 / §7.5 / §2.4 / §10）。
 *
 * 覆盖：
 *  - POST /events/batch：合法/非法混批、逐条幂等、隐私净化、50 条上限、鉴权与 channel 推导；
 *  - 日聚合：走 job_queue（FOR UPDATE SKIP LOCKED）幂等 upsert 到 analytics_daily_metrics；
 *  - 漏斗：对话 → 候选 → 下单 → 支付（去重 session 计数）；
 *  - 看板：运营 overview 使用真实埋点流量口径、商家看板读取真实 merchant_result_viewed；
 *  - 权限：越权拒绝（KTT_1002）与未认证（KTT_1001）。
 * 使用真实 PostgreSQL（docker compose up -d postgres）；测试数据结束清理。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { hashPassword } from '../../packages/domain-identity/src/index.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildMerchantUseCases } from '../../apps/api/src/bootstrap/merchant.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';
import { buildAnalyticsUseCases, type AnalyticsUseCases } from '../../apps/api/src/bootstrap/analytics.ts';
import { enqueueDailyAggregation } from '../../packages/domain-analytics/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
const PASSWORD = 'ItAnalytics!2026';
const INGEST_DAY = '2026-10-05';
const FUNNEL_DAY = '2026-09-20';

let context: DbContext;
let repositories: Repositories;
let app: Awaited<ReturnType<typeof buildServer>>;
let analytics: AnalyticsUseCases;

const createdEventIds: string[] = [];
const createdVisitorIds: string[] = [];
const createdStaffIds: string[] = [];
const createdMerchantIds: string[] = [];
let operatorToken = '';
let merchantAdminToken = '';
let merchantId = '';

function isoOn(day: string, hour: number): string {
  return day + 'T' + String(hour).padStart(2, '0') + ':00:00.000Z';
}

interface EventPayload {
  eventId?: string;
  sessionId?: string;
  eventName?: string;
  occurredAt?: string;
  locale?: string;
  merchantId?: string;
  businessOrderId?: string;
  properties?: Record<string, unknown>;
}

function event(input: EventPayload): Record<string, unknown> {
  const eventId = input.eventId ?? randomUUID();
  createdEventIds.push(eventId);
  return {
    eventId,
    sessionId: input.sessionId ?? randomUUID(),
    eventName: input.eventName ?? 'conversation_started',
    occurredAt: input.occurredAt ?? new Date().toISOString(),
    ...(input.locale !== undefined ? { locale: input.locale } : {}),
    ...(input.merchantId !== undefined ? { merchantId: input.merchantId } : {}),
    ...(input.businessOrderId !== undefined ? { businessOrderId: input.businessOrderId } : {}),
    ...(input.properties !== undefined ? { properties: input.properties } : {}),
  };
}

async function anonymousSession(): Promise<{ cookie: string; visitorId: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/sessions/anonymous',
    payload: { locale: 'zh-CN', channel: 'h5' },
  });
  expect(response.statusCode).toBe(200);
  const cookie = String(response.headers['set-cookie']).split(';')[0] ?? '';
  // kt_vid 现为服务端签名令牌（P1-4），真实 visitorId 取响应体而非 Cookie 值。
  const visitorId = response.json().data.visitorId as string;
  createdVisitorIds.push(visitorId);
  return { cookie, visitorId };
}

async function createStaff(
  role: 'operator' | 'merchant_admin',
  boundMerchantId: string | null,
): Promise<string> {
  const username = 'it23-' + role.slice(0, 4) + '-' + randomUUID().slice(0, 8);
  const created = await repositories.staffUsers.create({
    username,
    passwordHash: hashPassword(PASSWORD),
    role,
    displayName: '埋点测试',
    merchantId: boundMerchantId,
  });
  createdStaffIds.push(created.id);
  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/staff/auth/login',
    payload: { username, password: PASSWORD },
  });
  expect(login.statusCode).toBe(200);
  return login.json().data.accessToken as string;
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 8, applicationName: 'ktt-it-analytics' });
  repositories = createRepositories(context.db);
  await context.pool.query('SELECT 1');

  const identity = buildIdentityUseCases({ env, repositories });
  analytics = buildAnalyticsUseCases({ repositories });
  app = await buildServer({ env, context, identity, analytics });
  await app.ready();

  const merchantUseCases = buildMerchantUseCases({ env, repositories });
  const merchant = await merchantUseCases.merchantService.createMerchant({
    actorId: randomUUID(),
    requestId: null,
    ipHash: null,
    data: {
      category: 'restaurant',
      legalName: '埋点测试餐饮有限公司',
      displayName: '埋点测试餐饮',
      addressText: '口岸区 23 号',
      translations: [{ locale: 'zh-CN', displayName: '埋点测试餐饮', summary: 's', addressText: 'a', notices: null }],
    },
  });
  merchantId = merchant.merchant.id;
  createdMerchantIds.push(merchantId);

  operatorToken = await createStaff('operator', null);
  merchantAdminToken = await createStaff('merchant_admin', merchantId);

  // 预置一个匿名访客（供后续埋点用例复用 cookie 逻辑；此处仅确保会话可建立）。
  await anonymousSession();
});

afterAll(async () => {
  if (context) {
    if (createdEventIds.length > 0) {
      await context.pool.query('DELETE FROM analytics_events WHERE event_id = ANY($1::uuid[])', [createdEventIds]);
    }
    await context.pool.query("DELETE FROM analytics_daily_metrics WHERE metric_date IN ('" + INGEST_DAY + "','" + FUNNEL_DAY + "')");
    await context.pool.query("DELETE FROM job_queue WHERE job_type = 'analytics.daily.aggregate' AND dedupe_key LIKE 'analytics-daily-%'");
    if (createdStaffIds.length > 0) {
      await context.pool.query('DELETE FROM staff_users WHERE id = ANY($1::uuid[])', [createdStaffIds]);
    }
    if (createdMerchantIds.length > 0) {
      await context.pool.query('DELETE FROM merchant_translations WHERE merchant_id = ANY($1::uuid[])', [createdMerchantIds]);
      await context.pool.query('DELETE FROM merchants WHERE id = ANY($1::uuid[])', [createdMerchantIds]);
    }
    if (createdVisitorIds.length > 0) {
      await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [createdVisitorIds]);
    }
    await app.close();
  }
});

describe('POST /events/batch 埋点接收', () => {
  it('匿名访客合法批量：逐条接收并落真实 channel/visitor', async () => {
    const { cookie, visitorId } = await anonymousSession();
    const sessionId = randomUUID();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/events/batch',
      headers: { cookie },
      payload: {
        events: [
          event({ sessionId, eventName: 'conversation_started', locale: 'zh-CN' }),
          event({ sessionId, eventName: 'candidates_presented', locale: 'zh-CN' }),
          event({ sessionId, eventName: 'order_created', locale: 'zh-CN' }),
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ accepted: 3, duplicates: 0, rejected: 0 });

    const stored = await context.pool.query(
      'SELECT channel, visitor_id, locale FROM analytics_events WHERE session_id = $1',
      [sessionId],
    );
    expect(stored.rowCount).toBe(3);
    for (const row of stored.rows) {
      expect(row.channel).toBe('h5');
      expect(row.visitor_id).toBe(visitorId);
      expect(row.locale).toBe('zh-CN');
    }
  });

  it('非法条目不阻断：计入 rejected，合法条仍接收', async () => {
    const { cookie } = await anonymousSession();
    const validId = randomUUID();
    createdEventIds.push(validId);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/events/batch',
      headers: { cookie },
      payload: {
        events: [
          { eventId: validId, sessionId: randomUUID(), eventName: 'conversation_started', occurredAt: new Date().toISOString() },
          { eventId: 'not-a-uuid', sessionId: randomUUID(), eventName: 'conversation_started', occurredAt: new Date().toISOString() },
          { eventId: randomUUID(), sessionId: randomUUID(), eventName: '', occurredAt: new Date().toISOString() },
          { eventId: randomUUID(), sessionId: randomUUID(), eventName: 'conversation_started', occurredAt: 'not-a-date' },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ accepted: 1, duplicates: 0, rejected: 3 });
  });

  it('幂等：批内与跨批重复 eventId → duplicates，不重复写入', async () => {
    const { cookie } = await anonymousSession();
    const duplicateId = randomUUID();
    createdEventIds.push(duplicateId);
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/events/batch',
      headers: { cookie },
      payload: {
        events: [
          { eventId: duplicateId, sessionId: randomUUID(), eventName: 'conversation_started', occurredAt: new Date().toISOString() },
          { eventId: duplicateId, sessionId: randomUUID(), eventName: 'conversation_started', occurredAt: new Date().toISOString() },
        ],
      },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toEqual({ accepted: 1, duplicates: 1, rejected: 0 });

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/events/batch',
      headers: { cookie },
      payload: {
        events: [
          { eventId: duplicateId, sessionId: randomUUID(), eventName: 'conversation_started', occurredAt: new Date().toISOString() },
        ],
      },
    });
    expect(second.json().data).toEqual({ accepted: 0, duplicates: 1, rejected: 0 });
    const count = await context.pool.query('SELECT count(*)::int AS c FROM analytics_events WHERE event_id = $1', [duplicateId]);
    expect(count.rows[0].c).toBe(1);
  });

  it('隐私：敏感键被移除、手机号被脱敏、超大 properties 拒绝', async () => {
    const { cookie } = await anonymousSession();
    const sensitiveId = randomUUID();
    createdEventIds.push(sensitiveId);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/events/batch',
      headers: { cookie },
      payload: {
        events: [
          {
            eventId: sensitiveId,
            sessionId: randomUUID(),
            eventName: 'conversation_started',
            occurredAt: new Date().toISOString(),
            properties: {
              phone: '13800138000',
              token: 'super-secret',
              note: 'call 13800138000',
              nested: { idCard: '110101199001011234', ok: 1 },
              keep: 'hotel',
            },
          },
          {
            eventId: randomUUID(),
            sessionId: randomUUID(),
            eventName: 'conversation_started',
            occurredAt: new Date().toISOString(),
            properties: { blob: 'x'.repeat(5000) },
          },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ accepted: 1, duplicates: 0, rejected: 1 });

    const stored = await context.pool.query('SELECT properties FROM analytics_events WHERE event_id = $1', [sensitiveId]);
    const properties = stored.rows[0].properties as Record<string, unknown>;
    expect(properties.phone).toBeUndefined();
    expect(properties.token).toBeUndefined();
    expect(properties.note).toBe('call [redacted]');
    expect((properties.nested as Record<string, unknown>).idCard).toBeUndefined();
    expect((properties.nested as Record<string, unknown>).ok).toBe(1);
    expect(properties.keep).toBe('hotel');
  });

  it('超过 50 条 → KTT_1000；未认证 → KTT_1001', async () => {
    const { cookie } = await anonymousSession();
    const tooMany = await app.inject({
      method: 'POST',
      url: '/api/v1/events/batch',
      headers: { cookie },
      payload: { events: Array.from({ length: 51 }, () => event({})) },
    });
    expect(tooMany.statusCode).toBe(400);
    expect(tooMany.json().error.code).toBe('KTT_1000');

    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/v1/events/batch',
      payload: { events: [event({})] },
    });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.json().error.code).toBe('KTT_1001');
  });

  it('员工 Bearer → channel=admin_assist 且 visitor_id 为空', async () => {
    const sessionId = randomUUID();
    const eventId = randomUUID();
    createdEventIds.push(eventId);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/events/batch',
      headers: { authorization: 'Bearer ' + operatorToken },
      payload: {
        events: [{ eventId, sessionId, eventName: 'admin_dashboard_viewed', occurredAt: new Date().toISOString() }],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.accepted).toBe(1);
    const stored = await context.pool.query('SELECT channel, visitor_id FROM analytics_events WHERE event_id = $1', [eventId]);
    expect(stored.rows[0].channel).toBe('admin_assist');
    expect(stored.rows[0].visitor_id).toBeNull();
  });
});

describe('日聚合（job_queue）幂等', () => {
  it('同一天重复聚合结果一致，并经 JobWorker 成功消费', async () => {
    const { cookie } = await anonymousSession();
    const sessionId = randomUUID();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/events/batch',
      headers: { cookie },
      payload: {
        events: [
          event({ sessionId, eventName: 'conversation_started', occurredAt: isoOn(INGEST_DAY, 9), locale: 'zh-CN' }),
          event({ sessionId, eventName: 'candidates_presented', occurredAt: isoOn(INGEST_DAY, 9), locale: 'zh-CN' }),
        ],
      },
    });
    expect(response.statusCode).toBe(200);

    const first = await analytics.aggregation.aggregate(INGEST_DAY);
    expect(first.metricCount).toBe(12);
    const metricsAfterFirst = await repositories.analyticsDailyMetrics.listByDate(INGEST_DAY);
    const snapshotFirst = new Map(metricsAfterFirst.map((row) => [row.metricName, row.metricValue]));
    expect(snapshotFirst.get('sessions')).toBeGreaterThanOrEqual(1);
    expect(snapshotFirst.get('funnel_conversation')).toBeGreaterThanOrEqual(1);

    const second = await analytics.aggregation.aggregate(INGEST_DAY);
    expect(second).toEqual(first);
    const metricsAfterSecond = await repositories.analyticsDailyMetrics.listByDate(INGEST_DAY);
    const snapshotSecond = new Map(metricsAfterSecond.map((row) => [row.metricName, row.metricValue]));
    expect(metricsAfterSecond.length).toBe(metricsAfterFirst.length);
    expect(snapshotSecond).toEqual(snapshotFirst);

    const jobId = await enqueueDailyAggregation(repositories.jobs, INGEST_DAY);
    const summary = await analytics.worker.runOnce(20);
    // runOnce 领取的是共享测试队列（任意 job_type）：其它用例或并发测试文件遗留的 job 在本 worker
    // 中没有注册 handler，会被记为 failed（no handler: …），使全局 summary.failed 抖动。
    // 因此本用例只断言“自己入队的 job 被成功消费”，不把全局 failed 计数当作判定依据。
    expect(summary.claimed).toBeGreaterThanOrEqual(1);
    const job = await context.pool.query('SELECT status FROM job_queue WHERE id = $1', [jobId]);
    expect(job.rows[0].status).toBe('succeeded');
  });
});

describe('核心漏斗与运营看板（真实埋点口径）', () => {
  it('funnels 按去重 session 计算：对话 → 候选 → 下单 → 支付', async () => {
    const { cookie } = await anonymousSession();
    const full = randomUUID();
    const partial = randomUUID();
    const onlyEntry = randomUUID();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/events/batch',
      headers: { cookie },
      payload: {
        events: [
          event({ sessionId: full, eventName: 'conversation_started', occurredAt: isoOn(FUNNEL_DAY, 8) }),
          event({ sessionId: full, eventName: 'candidates_presented', occurredAt: isoOn(FUNNEL_DAY, 8) }),
          event({ sessionId: full, eventName: 'order_created', occurredAt: isoOn(FUNNEL_DAY, 9) }),
          event({ sessionId: full, eventName: 'payment_succeeded', occurredAt: isoOn(FUNNEL_DAY, 9) }),
          event({ sessionId: partial, eventName: 'conversation_started', occurredAt: isoOn(FUNNEL_DAY, 10) }),
          event({ sessionId: partial, eventName: 'candidates_presented', occurredAt: isoOn(FUNNEL_DAY, 10) }),
          event({ sessionId: onlyEntry, eventName: 'conversation_started', occurredAt: isoOn(FUNNEL_DAY, 11) }),
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.accepted).toBe(7);

    const overview = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/analytics/overview?from=' + FUNNEL_DAY + '&to=' + FUNNEL_DAY,
      headers: { authorization: 'Bearer ' + operatorToken },
    });
    expect(overview.statusCode).toBe(200);
    const data = overview.json().data;
    const byStep = new Map(
      (data.funnels as Array<{ step: string; count: number; rate: number }>).map((step) => [step.step, step]),
    );
    expect(byStep.get('conversation')?.count).toBe(3);
    expect(byStep.get('candidates')?.count).toBe(2);
    expect(byStep.get('order')?.count).toBe(1);
    expect(byStep.get('payment')?.count).toBe(1);
    expect(byStep.get('conversation')?.rate).toBe(1);
    expect(byStep.get('payment')?.rate).toBeCloseTo(1 / 3, 5);
    // 流量口径来自真实埋点（去重 visitor / session），不再使用 conversations 计数。
    expect(data.traffic.sessions).toBeGreaterThanOrEqual(3);
    expect(data.traffic.visitors).toBeGreaterThanOrEqual(1);
  });
});

describe('看板权限与商家看板', () => {
  it('越权/未认证拒绝；商家看板读取真实 merchant_result_viewed', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/analytics/overview?from=2026-10-01&to=2026-10-31',
      headers: { authorization: 'Bearer ' + merchantAdminToken },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('KTT_1002');

    const unauthenticated = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/analytics/overview?from=2026-10-01&to=2026-10-31',
    });
    expect(unauthenticated.statusCode).toBe(401);

    const operatorMerchantDashboard = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/dashboard?from=2026-10-01&to=2026-10-31',
      headers: { authorization: 'Bearer ' + operatorToken },
    });
    expect(operatorMerchantDashboard.statusCode).toBe(403);

    const { cookie } = await anonymousSession();
    const sessionId = randomUUID();
    const from = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
    const to = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const now = new Date().toISOString();
    const viewed = await app.inject({
      method: 'POST',
      url: '/api/v1/events/batch',
      headers: { cookie },
      payload: {
        events: [
          event({ sessionId, eventName: 'merchant_result_viewed', occurredAt: now, merchantId }),
          event({ sessionId, eventName: 'merchant_result_viewed', occurredAt: now, merchantId }),
          event({ sessionId, eventName: 'merchant_result_viewed', occurredAt: now, merchantId }),
        ],
      },
    });
    expect(viewed.statusCode).toBe(200);
    expect(viewed.json().data.accepted).toBe(3);

    const dashboard = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/dashboard?from=' + from + '&to=' + to,
      headers: { authorization: 'Bearer ' + merchantAdminToken },
    });
    expect(dashboard.statusCode).toBe(200);
    expect(dashboard.json().data.views).toBeGreaterThanOrEqual(3);
    expect(typeof dashboard.json().data.conversionRate).toBe('number');
  });
});
