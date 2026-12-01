/**
 * 集成测试：餐饮休闲结构化检索、电话/导航线索与商家看板（ARCH_SPEC Task 17 / §7.3 / §7.4 / §8 / §1.5）
 *
 * 覆盖：
 *  - 三语结构化检索：locale 译文 + zh-CN 回退；品类/价格带/清真/停车/营业中/距离过滤；
 *  - 电话/导航线索记录与 actionUrl；有效线索判定（无时长=null，≥30 秒=true）；
 *  - 商家看板聚合（views/leads/effectiveLeads/orders/conversionRate）；
 *  - HTTP：POST /leads 幂等、非法商家 1003、商家看板、公开三语商家检索。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import {
  EFFECTIVE_LEAD_MIN_SECONDS,
  LeadSearchService,
  LeadService,
  MerchantDashboardService,
  determineEffective,
  systemClock,
} from '../../packages/domain-lead/src/index.ts';
import type { MerchantDirectoryPort } from '../../packages/domain-lead/src/index.ts';
import { buildMerchantUseCases, type MerchantUseCases } from '../../apps/api/src/bootstrap/merchant.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
const PREFIX = 'it17-';

let context: DbContext;
let repositories: Repositories;
let merchantUseCases: MerchantUseCases;
let merchantDirectory: MerchantDirectoryPort;
let leads: LeadService;
let search: LeadSearchService;
let dashboard: MerchantDashboardService;
const createdMerchantIds: string[] = [];
const createdStaffIds: string[] = [];
const createdVisitorIds: string[] = [];
const createdRequestIds: string[] = [];
const ACTOR = { actorId: randomUUID(), requestId: null, ipHash: null };

interface MerchantOptions {
  category: 'restaurant' | 'leisure' | 'shopping_fulfiller';
  priceBand?: 'budget' | 'mid' | 'premium';
  halal?: boolean;
  parkingTags?: string[];
  longitude?: number;
  latitude?: number;
  openNow?: boolean;
  locales?: Array<'zh-CN' | 'ru-RU' | 'kk-KZ'>;
  initialStaff?: { username: string; password: string; displayName: string; role: 'merchant_admin' };
}

async function createMerchant(prefix: string, options: MerchantOptions): Promise<string> {
  const locales = options.locales ?? ['zh-CN', 'ru-RU', 'kk-KZ'];
  const labels: Record<string, string> = { 'zh-CN': '餐馆', 'ru-RU': 'ресторан', 'kk-KZ': 'мейрамхана' };
  const translations = locales.map((locale) => ({
    locale,
    displayName: prefix + '-' + labels[locale],
    summary: 'summary-' + locale,
    addressText: '霍尔果斯市友谊路 ' + locale,
    notices: null,
  }));
  const result = await merchantUseCases.merchantService.createMerchant({
    ...ACTOR,
    data: {
      category: options.category,
      legalName: prefix + '有限公司',
      displayName: prefix + '-zh',
      addressText: '霍尔果斯市友谊路',
      ...(options.longitude !== undefined ? { longitude: options.longitude } : {}),
      ...(options.latitude !== undefined ? { latitude: options.latitude } : {}),
      ...(options.priceBand !== undefined ? { priceBand: options.priceBand } : {}),
      ...(options.halal !== undefined ? { halal: options.halal } : {}),
      ...(options.parkingTags !== undefined ? { parkingTags: options.parkingTags } : {}),
      translations,
      ...(options.initialStaff !== undefined ? { initialStaff: options.initialStaff } : {}),
    },
  });
  createdMerchantIds.push(result.merchant.id);
  if (result.staffUser) createdStaffIds.push(result.staffUser.staffUserId);
  await context.pool.query("UPDATE merchants SET status = 'active', business_hours = $2 WHERE id = $1", [
    result.merchant.id,
    JSON.stringify({ openNow: options.openNow ?? false }),
  ]);
  return result.merchant.id;
}

async function newVisitorId(): Promise<string> {
  const visitor = await repositories.visitors.create({ locale: 'ru-RU' });
  createdVisitorIds.push(visitor.id);
  return visitor.id;
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 8, applicationName: 'ktt-it-leads' });
  repositories = createRepositories(context.db);
  merchantUseCases = buildMerchantUseCases({ env, repositories });
  merchantDirectory = {
    findById: (id) => repositories.merchants.findById(id),
    list: (filter) => repositories.merchants.list(filter),
    listTranslations: (id) => repositories.merchants.listTranslations(id),
  };
  const clock = systemClock;
  const ids = { next: () => randomUUID() };
  leads = new LeadService({ leads: repositories.leads, merchants: merchantDirectory, clock, ids });
  search = new LeadSearchService({ merchants: merchantDirectory });
  dashboard = new MerchantDashboardService({
    merchants: merchantDirectory,
    leads: repositories.leads,
    dashboard: repositories.merchantDashboard,
    clock,
  });
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (createdMerchantIds.length > 0) {
    await context.pool.query('DELETE FROM leads WHERE merchant_id = ANY($1::uuid[])', [createdMerchantIds]);
    await context.pool.query('DELETE FROM analytics_events WHERE merchant_id = ANY($1::uuid[])', [createdMerchantIds]);
  }
  if (createdRequestIds.length > 0) {
    await context.pool.query(
      'DELETE FROM dispatch_tasks WHERE shopping_order_id IN (SELECT id FROM shopping_orders WHERE shopping_request_id = ANY($1::uuid[]))',
      [createdRequestIds],
    );
    await context.pool.query('DELETE FROM shopping_orders WHERE shopping_request_id = ANY($1::uuid[])', [createdRequestIds]);
    await context.pool.query('DELETE FROM shopping_quotes WHERE shopping_request_id = ANY($1::uuid[])', [createdRequestIds]);
    await context.pool.query('DELETE FROM shopping_requests WHERE id = ANY($1::uuid[])', [createdRequestIds]);
  }
  if (createdMerchantIds.length > 0) {
    await context.pool.query('DELETE FROM merchants WHERE id = ANY($1::uuid[])', [createdMerchantIds]);
  }
  if (createdStaffIds.length > 0) {
    await context.pool.query('DELETE FROM staff_refresh_tokens WHERE staff_user_id = ANY($1::uuid[])', [createdStaffIds]);
    await context.pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [createdStaffIds]);
    await context.pool.query('DELETE FROM staff_users WHERE id = ANY($1::uuid[])', [createdStaffIds]);
  }
  if (createdVisitorIds.length > 0) {
    await context.pool.query('DELETE FROM user_identities WHERE visitor_id = ANY($1::uuid[])', [createdVisitorIds]);
    await context.pool.query('DELETE FROM user_profiles WHERE visitor_id = ANY($1::uuid[])', [createdVisitorIds]);
    await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [createdVisitorIds]);
  }
  await context.close();
});

describe('Task 32 餐饮休闲名称/关键词检索（§4.4 可选 query）', () => {
  it('非空 query 只返回名称命中商户；缺省时保持既有全品类', async () => {
    const unique = PREFIX + 'kw' + randomUUID().slice(0, 6);
    const hit = await createMerchant(unique, { category: 'restaurant', locales: ['zh-CN'] });
    const miss = await createMerchant(PREFIX + 'kx' + randomUUID().slice(0, 6), {
      category: 'restaurant',
      locales: ['zh-CN'],
    });
    const matched = await search.search({
      category: 'restaurant',
      locale: 'zh-CN',
      query: unique,
      pageSize: 50,
    });
    expect(matched.items.map((item) => item.merchantId)).toEqual([hit]);
    const all = await search.search({ category: 'restaurant', locale: 'zh-CN', pageSize: 50 });
    const allIds = all.items.map((item) => item.merchantId);
    expect(allIds).toContain(hit);
    expect(allIds).toContain(miss);
  });
});

describe('有效线索判定（§8）', () => {
  it('无时长=null；≥30 秒=true；<30 秒=false', () => {
    expect(EFFECTIVE_LEAD_MIN_SECONDS).toBe(30);
    expect(determineEffective({ leadType: 'phone', durationSeconds: null })).toBeNull();
    expect(determineEffective({ leadType: 'phone' })).toBeNull();
    expect(determineEffective({ leadType: 'phone', durationSeconds: 45 })).toBe(true);
    expect(determineEffective({ leadType: 'phone', durationSeconds: 30 })).toBe(true);
    expect(determineEffective({ leadType: 'phone', durationSeconds: 10 })).toBe(false);
  });
});

describe('餐饮休闲结构化检索（三语）', () => {
  it('locale 译文优先，缺失回退 zh-CN；结构化过滤生效', async () => {
    const near = {
      category: 'restaurant' as const,
      priceBand: 'budget' as const,
      halal: true,
      parkingTags: ['truck'],
      longitude: 80.4,
      latitude: 44.2,
      openNow: true,
    };
    const budget = await createMerchant(PREFIX + 'a' + randomUUID().slice(0, 4), near);
    const premium = await createMerchant(PREFIX + 'b' + randomUUID().slice(0, 4), {
      category: 'leisure',
      priceBand: 'premium',
      longitude: 70.0,
      latitude: 30.0,
      locales: ['zh-CN'],
    });
    const other = await createMerchant(PREFIX + 'c' + randomUUID().slice(0, 4), {
      category: 'restaurant',
      priceBand: 'budget',
      halal: false,
    });

    const ru = await search.search({ category: 'restaurant', locale: 'ru-RU', pageSize: 50 });
    const ruIds = ru.items.map((item) => item.merchantId);
    expect(ruIds).toContain(budget);
    expect(ruIds).toContain(other);
    expect(ru.items.find((item) => item.merchantId === budget)?.displayName).toContain('ресторан');

    const kk = await search.search({ category: 'leisure', locale: 'kk-KZ', pageSize: 50 });
    const leisureCard = kk.items.find((item) => item.merchantId === premium);
    expect(leisureCard).toBeTruthy();
    // leisure 仅有 zh-CN 译文 -> 回退中文，不报错（§2.6）
    expect(leisureCard?.displayName).toContain('餐馆');

    const halalOnly = await search.search({ category: 'restaurant', locale: 'zh-CN', halal: true, pageSize: 50 });
    // 共享 dev 库可能含 seed 商户（如「丝路餐厅」亦为清真）：只断言过滤语义，不假定商户表为空。
    const halalIds = halalOnly.items.map((item) => item.merchantId);
    expect(halalIds).toContain(budget);
    expect(halalIds).not.toContain(other);

    const truckOnly = await search.search({ category: 'restaurant', locale: 'zh-CN', parkingTag: 'truck', pageSize: 50 });
    expect(truckOnly.items.map((item) => item.merchantId)).toEqual([budget]);

    const openOnly = await search.search({ category: 'restaurant', locale: 'zh-CN', openNow: true, pageSize: 50 });
    expect(openOnly.items.map((item) => item.merchantId)).toEqual([budget]);

    const nearOnly = await search.search({
      category: 'restaurant',
      locale: 'ru-RU',
      longitude: 80.41,
      latitude: 44.21,
      maxDistanceMeters: 5000,
      pageSize: 50,
    });
    const nearIds = nearOnly.items.map((item) => item.merchantId);
    expect(nearIds).toContain(budget);
    expect(nearOnly.items.find((item) => item.merchantId === budget)?.distanceMeters).toBeLessThan(5000);
  });
});

describe('电话/导航线索记录', () => {
  it('phone/navigation actionUrl 与有效线索落库；非法商家 1003', async () => {
    const merchant = await createMerchant(PREFIX + 'd' + randomUUID().slice(0, 4), {
      category: 'restaurant',
      longitude: 80.4,
      latitude: 44.2,
      openNow: true,
    });
    const visitorId = await newVisitorId();

    const phone = await leads.record({
      visitorId,
      merchantId: merchant,
      leadType: 'phone',
      sourceChannel: 'h5',
      metadata: { phone: '+8613800000000' },
    });
    expect(phone.actionUrl).toBe('tel:+8613800000000');
    expect(phone.lead.effective).toBeNull();

    const nav = await leads.record({ visitorId, merchantId: merchant, leadType: 'navigation', sourceChannel: 'h5' });
    expect(nav.actionUrl).toBe('geo:44.2,80.4');
    expect(nav.lead.effective).toBeNull();

    const effective = await leads.record({
      visitorId,
      merchantId: merchant,
      leadType: 'phone',
      sourceChannel: 'h5',
      durationSeconds: 45,
    });
    expect(effective.lead.effective).toBe(true);

    const short = await leads.record({
      visitorId,
      merchantId: merchant,
      leadType: 'phone',
      sourceChannel: 'h5',
      durationSeconds: 5,
    });
    expect(short.lead.effective).toBe(false);

    const listed = await leads.listForMerchant({ merchantId: merchant });
    expect(listed.items.length).toBe(4);

    await expect(
      leads.record({ visitorId, merchantId: randomUUID(), leadType: 'phone', sourceChannel: 'h5' }),
    ).rejects.toMatchObject({ code: 'KTT_1003' });
  });
});

describe('商家看板聚合（§7.4 / §1.5）', () => {
  it('views/leads/effectiveLeads/orders/conversionRate 计算正确', async () => {
    const merchant = await createMerchant(PREFIX + 'e' + randomUUID().slice(0, 4), {
      category: 'restaurant',
      longitude: 80.4,
      latitude: 44.2,
      openNow: true,
    });
    const visitorId = await newVisitorId();
    const sessionId = randomUUID();
    for (let index = 0; index < 3; index += 1) {
      await context.pool.query(
        'INSERT INTO analytics_events (event_id, visitor_id, session_id, event_name, channel, locale, merchant_id, properties, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [randomUUID(), visitorId, sessionId, 'merchant_result_viewed', 'h5', 'ru-RU', merchant, '{}', new Date()],
      );
    }
    await leads.record({ visitorId, merchantId: merchant, leadType: 'phone', sourceChannel: 'h5', durationSeconds: 45 });
    await leads.record({ visitorId, merchantId: merchant, leadType: 'navigation', sourceChannel: 'h5' });

    // 一条代搜订单（履约商家 = 本商家）计入 orders
    const request = await repositories.shoppingRequests.create({
      requestNo: 'SR' + randomUUID().replace(/-/g, '').slice(0, 10),
      visitorId,
      conversationId: null,
      locale: 'zh-CN',
      originalText: '测试',
      normalizedZh: null,
      specifications: {},
      budgetMinFen: null,
      budgetMaxFen: null,
      neededBy: null,
      status: 'dispatched',
    });
    createdRequestIds.push(request.id);
    const [quote] = await repositories.shoppingQuotes.insertMany(request.id, [
      {
        productId: null,
        sourceSnapshot: {},
        itemPriceFen: 1000,
        estimatedShippingFen: 0,
        serviceFeeRate: 0.05,
        serviceFeeFen: 50,
        totalFen: 1050,
        expiresAt: new Date(Date.now() + 3600000),
        rank: 1,
      },
    ]);
    await repositories.shoppingOrders.create({
      orderNo: 'SP' + randomUUID().replace(/-/g, '').slice(0, 10),
      shoppingRequestId: request.id,
      shoppingQuoteId: quote!.id,
      visitorId,
      fulfillerMerchantId: merchant,
      goodsAmountFen: 1000,
      shippingAmountFen: 0,
      serviceFeeFen: 50,
      platformFeeFen: 20,
      fulfillerFeeFen: 30,
      totalPayableFen: 1050,
      paymentMode: 'merchant_direct',
      status: 'pending_payment',
    });

    const from = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const to = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const summary = await dashboard.summary({ merchantId: merchant, from, to });
    expect(summary.views).toBe(3);
    expect(summary.leads).toBe(2);
    expect(summary.effectiveLeads).toBe(1);
    expect(summary.orders).toBe(1);
    expect(summary.conversionRate).toBeCloseTo(2 / 3, 6);
    expect(summary.dataDelayedMinutes).toBeLessThanOrEqual(15);
  });
});

describe('线索与看板 HTTP 契约', () => {
  it('POST /leads 幂等；非法商家 1003；商家看板与公开三语检索', async () => {
    const httpContext = createDbContext({ connectionString: env.DATABASE_URL, max: 8, applicationName: 'ktt-it-leads-http' });
    const httpRepositories = createRepositories(httpContext.db);
    const httpMerchant = buildMerchantUseCases({ env, repositories: httpRepositories });
    const identity = buildIdentityUseCases({ env, repositories: httpRepositories });
    const username = 'it17-' + randomUUID().slice(0, 8);
    const merchantId = await createMerchant(PREFIX + 'f' + randomUUID().slice(0, 4), {
      category: 'restaurant',
      longitude: 80.4,
      latitude: 44.2,
      openNow: true,
      initialStaff: { username, password: 'ItLead!2026', displayName: '线索管理员', role: 'merchant_admin' },
    });
    const app = await buildServer({
      env,
      context: httpContext,
      identity,
      merchant: httpMerchant,
      idempotency: httpRepositories.idempotency,
    });
    await app.ready();
    try {
      const session = await app.inject({ method: 'POST', url: '/api/v1/sessions/anonymous', payload: { locale: 'ru-RU', channel: 'h5' } });
      const cookie = String(session.headers['set-cookie']).split(';')[0] ?? '';

      const payload = { merchantId, leadType: 'navigation', sourceChannel: 'h5' };
      const created = await app.inject({ method: 'POST', url: '/api/v1/leads', headers: { cookie }, payload });
      expect(created.statusCode).toBe(200);
      const leadId = created.json().data.leadId as string;
      expect(created.json().data.actionUrl).toBe('geo:44.2,80.4');

      const replay = await app.inject({ method: 'POST', url: '/api/v1/leads', headers: { cookie }, payload });
      expect(replay.statusCode).toBe(200);
      expect(replay.json().data.leadId).toBe(leadId);

      const missing = await app.inject({
        method: 'POST',
        url: '/api/v1/leads',
        headers: { cookie },
        payload: { merchantId: randomUUID(), leadType: 'phone', sourceChannel: 'h5' },
      });
      expect(missing.statusCode).toBe(404);
      expect(missing.json().error.code).toBe('KTT_1003');

      const publicList = await app.inject({ method: 'GET', url: '/api/v1/merchants?category=restaurant&locale=ru-RU' });
      expect(publicList.statusCode).toBe(200);
      const card = publicList.json().data.items.find((item: { merchantId: string }) => item.merchantId === merchantId);
      expect(card?.displayName).toContain('ресторан');

      const login = await app.inject({ method: 'POST', url: '/api/v1/staff/auth/login', payload: { username, password: 'ItLead!2026' } });
      expect(login.statusCode).toBe(200);
      const auth = { authorization: 'Bearer ' + (login.json().data.accessToken as string) };

      const from = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const to = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const dash = await app.inject({ method: 'GET', url: '/api/v1/merchant/dashboard?from=' + from + '&to=' + to, headers: auth });
      expect(dash.statusCode).toBe(200);
      expect(dash.json().data.leads).toBeGreaterThanOrEqual(1);
    } finally {
      await app.close();
    }
  });
});
