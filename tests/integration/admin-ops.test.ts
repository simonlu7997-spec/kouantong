/**
 * 集成测试：运营后台缺口补齐（ARCH_SPEC §7.5 / Task 22）。
 * 覆盖：订单列表与强力干预、派单指派、商品池人工归类、目录同步/重建作业、
 * 对话列表与脱敏详情、运营看板、审计日志；以及每个端点的越权拒绝。
 * 使用真实 PostgreSQL（docker compose up -d postgres）；测试数据在结束后清理。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import {
  createDbContext,
  createRepositories,
  type DbContext,
  type Repositories,
} from '../../packages/db/src/index.ts';
import { encryptField, hashPassword, totpCode } from '../../packages/domain-identity/src/index.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildMerchantUseCases } from '../../apps/api/src/bootstrap/merchant.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
let repositories: Repositories;
let app: Awaited<ReturnType<typeof buildServer>>;

let merchantId = '';
let hotelOrderId = '';
let dispatchTaskId = '';
let shoppingOrderId = '';
let productId = '';
let categoryId = '';
let conversationId = '';
let operatorToken = '';
let superAdminToken = '';
let merchantAdminToken = '';
const createdStaffIds: string[] = [];
const createdProductIds: string[] = [];
const createdCategoryIds: string[] = [];
const createdConversationIds: string[] = [];
const createdVisitorIds: string[] = [];
const createdRequestIds: string[] = [];
const createdOrderIds: string[] = [];
const createdJobIds: string[] = [];
const idempotencyKeys: Array<{ scope: string; key: string }> = [];

const PASSWORD = 'ItOperator!2026';
const FIELD_KEY = env.FIELD_ENCRYPTION_KEY ?? 'dev-only-FIELD_ENCRYPTION_KEY-placeholder-0000000000';

async function createStaff(role: 'operator' | 'super_admin' | 'merchant_admin', boundMerchantId: string | null) {
  const username = 'itad-' + role.slice(0, 4) + '-' + randomUUID().slice(0, 8);
  const created = await repositories.staffUsers.create({
    username,
    passwordHash: hashPassword(PASSWORD),
    role,
    displayName: '运营测试',
    merchantId: boundMerchantId,
  });
  createdStaffIds.push(created.id);
  return username;
}

/** 为 super_admin 绑定 TOTP（基线强制）；返回演练 secret。 */
async function enableTotp(username: string): Promise<string> {
  const secret = 'JBSWY3DPEHPK3PXP';
  const record = await repositories.staffUsers.findByUsername(username);
  if (!record) throw new Error('员工不存在：' + username);
  await repositories.staffUsers.setTotpSecret(record.id, encryptField(secret, FIELD_KEY), new Date());
  return secret;
}

async function login(username: string, code?: string): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/staff/auth/login',
    payload: { username, password: PASSWORD, ...(code ? { totpCode: code } : {}) },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data.accessToken as string;
}

function key(scope: string): string {
  const value = randomUUID();
  idempotencyKeys.push({ scope, key: value });
  return value;
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 8, applicationName: 'ktt-it-admin-ops' });
  repositories = createRepositories(context.db);
  await context.pool.query('SELECT 1');

  const identity = buildIdentityUseCases({ env, repositories });
  app = await buildServer({ env, context, identity });
  await app.ready();

  const merchantUseCases = buildMerchantUseCases({ env, repositories });
  const merchant = await merchantUseCases.merchantService.createMerchant({
    actorId: randomUUID(),
    requestId: null,
    ipHash: null,
    data: {
      category: 'hotel',
      legalName: '运营测试宾馆有限公司',
      displayName: '运营测试宾馆',
      addressText: '霍尔果斯口岸区 1 号',
      translations: [
        { locale: 'zh-CN', displayName: '运营测试宾馆', summary: 's', addressText: 'a', notices: null },
      ],
    },
  });
  merchantId = merchant.merchant.id;

  const visitor = await repositories.visitors.create({ locale: 'zh-CN' });
  createdVisitorIds.push(visitor.id);

  const roomType = await repositories.roomTypes.create({
    merchantId,
    code: 'ITAD-' + randomUUID().slice(0, 6),
    nameZh: '测试房型',
    capacity: 2,
    basePriceFen: 25000,
    translations: [{ locale: 'zh-CN', name: '测试房型', description: null }],
  });

  const hotelOrder = await repositories.hotelOrders.create({
    orderNo: 'HT' + randomUUID().slice(0, 10),
    visitorId: visitor.id,
    merchantId,
    roomTypeId: roomType.id,
    checkInDate: '2026-10-09',
    checkOutDate: '2026-10-10',
    guestCount: 1,
    roomCount: 1,
    nightlyPriceFen: 25000,
    roomAmountFen: 25000,
    depositFen: 0,
    commissionRate: 0.1,
    commissionFen: 2500,
    totalPayableFen: 25000,
    status: 'paid',
    holdExpiresAt: null,
    contactName: null,
    contactPhoneCiphertext: null,
    specialRequests: null,
  });
  hotelOrderId = hotelOrder.id;

  const request = await repositories.shoppingRequests.create({
    requestNo: 'SR' + randomUUID().slice(0, 10),
    visitorId: visitor.id,
    conversationId: null,
    locale: 'zh-CN',
    originalText: '帮我找汽车配件',
    normalizedZh: null,
    specifications: {},
    budgetMinFen: null,
    budgetMaxFen: null,
    neededBy: null,
    status: 'selected',
  });
  createdRequestIds.push(request.id);
  const quotes = await repositories.shoppingQuotes.insertMany(request.id, [
    {
      productId: null,
      sourceSnapshot: { title: '汽车配件' },
      itemPriceFen: 1000,
      estimatedShippingFen: 500,
      serviceFeeRate: 0.05,
      serviceFeeFen: 100,
      totalFen: 1600,
      expiresAt: new Date(Date.now() + 86400000),
      rank: 1,
    },
  ]);
  const quote = quotes[0];
  if (!quote) throw new Error('quote 未创建');
  const shoppingOrder = await repositories.shoppingOrders.create({
    orderNo: 'SH' + randomUUID().slice(0, 10),
    shoppingRequestId: request.id,
    shoppingQuoteId: quote.id,
    visitorId: visitor.id,
    fulfillerMerchantId: null,
    goodsAmountFen: 1000,
    shippingAmountFen: 500,
    serviceFeeFen: 100,
    platformFeeFen: 50,
    fulfillerFeeFen: 50,
    totalPayableFen: 1600,
    paymentMode: 'alipay_split',
    status: 'paid',
  });
  shoppingOrderId = shoppingOrder.id;
  createdOrderIds.push(shoppingOrder.id);
  const task = await repositories.dispatchTasks.create({
    shoppingOrderId: shoppingOrder.id,
    assignedMerchantId: null,
    assignedStaffUserId: null,
    status: 'pending',
    dueAt: null,
  });
  dispatchTaskId = task.id;

  const product = await repositories.products.upsert({
    sourcePlatform: '1688',
    sourceProductId: 'ITAD-' + randomUUID().slice(0, 8),
    titleZh: '运营测试商品',
    sourceUrl: 'https://detail.1688.com/offer/itad.html',
    minPriceFen: 1200,
    maxPriceFen: 1500,
  });
  productId = product.record.id;
  createdProductIds.push(productId);

  const category = await repositories.productCategories.ensure({
    code: 'itad-' + randomUUID().slice(0, 6),
    nameZh: '测试类目',
  });
  categoryId = category.id;
  createdCategoryIds.push(category.id);

  const conversation = await repositories.conversations.create({
    visitorId: visitor.id,
    channel: 'h5',
    locale: 'kk-KZ',
  });
  conversationId = conversation.id;
  createdConversationIds.push(conversationId);
  await repositories.conversations.update(conversationId, { currentIntent: 'find_hotel', state: 'awaiting_choice' });
  await repositories.conversationMessages.create({
    conversationId,
    role: 'user',
    locale: 'kk-KZ',
    contentText: '请联系 13800138000',
  });
  await repositories.intentEvents.create({
    conversationId,
    messageId: null,
    intent: 'find_hotel',
    confidence: 0.92,
    slots: {},
    outcome: 'choices',
  });

  const operatorUsername = await createStaff('operator', null);
  const superAdminUsername = await createStaff('super_admin', null);
  const merchantAdminUsername = await createStaff('merchant_admin', merchantId);

  operatorToken = await login(operatorUsername);
  // super_admin 强制 TOTP（ARCH_SPEC §2.4）：先绑定再以动态码登录。
  const superAdminSecret = await enableTotp(superAdminUsername);
  superAdminToken = await login(superAdminUsername, totpCode(superAdminSecret, new Date()));
  merchantAdminToken = await login(merchantAdminUsername);
}, 120000);

afterAll(async () => {
  if (context && repositories) {
    if (idempotencyKeys.length > 0) {
      for (const entry of idempotencyKeys) {
        await context.pool.query('DELETE FROM idempotency_keys WHERE scope = $1 AND idempotency_key = $2', [entry.scope, entry.key]);
      }
    }
    if (createdJobIds.length > 0) {
      await context.pool.query('DELETE FROM job_queue WHERE id = ANY($1::uuid[])', [createdJobIds]);
    }
    if (createdOrderIds.length > 0) {
      await context.pool.query('DELETE FROM dispatch_tasks WHERE shopping_order_id = ANY($1::uuid[])', [createdOrderIds]);
      await context.pool.query('DELETE FROM shopping_orders WHERE id = ANY($1::uuid[])', [createdOrderIds]);
    }
    if (createdRequestIds.length > 0) {
      await context.pool.query('DELETE FROM shopping_quotes WHERE shopping_request_id = ANY($1::uuid[])', [createdRequestIds]);
      await context.pool.query('DELETE FROM shopping_requests WHERE id = ANY($1::uuid[])', [createdRequestIds]);
    }
    if (conversationId) {
      await context.pool.query('DELETE FROM intent_events WHERE conversation_id = $1', [conversationId]);
      await context.pool.query('DELETE FROM conversation_messages WHERE conversation_id = $1', [conversationId]);
      await context.pool.query('DELETE FROM conversations WHERE id = $1', [conversationId]);
    }
    if (hotelOrderId) await context.pool.query('DELETE FROM hotel_orders WHERE id = $1', [hotelOrderId]);
    if (merchantId) await context.pool.query('DELETE FROM hotel_room_types WHERE merchant_id = $1', [merchantId]);
    if (createdVisitorIds.length > 0) {
      await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [createdVisitorIds]);
    }
    if (createdCategoryIds.length > 0) {
      await context.pool.query('DELETE FROM products WHERE id = ANY($1::uuid[])', [createdProductIds]);
      await context.pool.query('DELETE FROM product_categories WHERE id = ANY($1::uuid[])', [createdCategoryIds]);
    }
    if (createdStaffIds.length > 0) {
      await context.pool.query('DELETE FROM staff_refresh_tokens WHERE staff_user_id = ANY($1::uuid[])', [createdStaffIds]);
    }
    if (merchantId) {
      await context.pool.query('DELETE FROM audit_logs WHERE resource_id = $1 OR actor_id = ANY($2::uuid[])', [merchantId, createdStaffIds]);
    } else if (createdStaffIds.length > 0) {
      await context.pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [createdStaffIds]);
    }
    if (createdStaffIds.length > 0) {
      await context.pool.query('DELETE FROM staff_users WHERE id = ANY($1::uuid[])', [createdStaffIds]);
    }
    if (merchantId) await context.pool.query('DELETE FROM merchants WHERE id = $1', [merchantId]);
  }
  if (app) await app.close();
});

const operatorAuth = () => ({ authorization: 'Bearer ' + operatorToken });

describe('运营后台缺口端点（Fastify inject + 真实 PostgreSQL）', () => {
  it('GET /admin/orders 返回住宿与代搜订单', async () => {
    const hotel = await app.inject({ method: 'GET', url: '/api/v1/admin/orders?type=hotel', headers: operatorAuth() });
    expect(hotel.statusCode).toBe(200);
    expect(hotel.json().data.items.map((item: { orderId: string }) => item.orderId)).toContain(hotelOrderId);

    const shopping = await app.inject({ method: 'GET', url: '/api/v1/admin/orders?type=shopping', headers: operatorAuth() });
    expect(shopping.statusCode).toBe(200);
    expect(shopping.json().data.items.map((item: { orderId: string }) => item.orderId)).toContain(shoppingOrderId);
  });

  it('POST /admin/hotel-orders/:id/override 强力干预：幂等键必填、confirm 生效且重复成功', async () => {
    const missing = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/hotel-orders/' + hotelOrderId + '/override',
      headers: operatorAuth(),
      payload: { action: 'confirm', reason: '运营确认' },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.code).toBe('KTT_1000');

    const idemKey = key('adminHotelOrderOverride');
    const confirmed = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/hotel-orders/' + hotelOrderId + '/override',
      headers: { ...operatorAuth(), 'idempotency-key': idemKey },
      payload: { action: 'confirm', reason: '运营确认' },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data.order.status).toBe('merchant_confirmed');

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/hotel-orders/' + hotelOrderId + '/override',
      headers: { ...operatorAuth(), 'idempotency-key': idemKey },
      payload: { action: 'confirm', reason: '运营确认' },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data.order.status).toBe('merchant_confirmed');
  });

  it('GET /admin/dispatch-tasks 与 POST /admin/dispatch-tasks/:id/assign 指派并幂等', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/admin/dispatch-tasks', headers: operatorAuth() });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.items.map((item: { dispatchTaskId: string }) => item.dispatchTaskId)).toContain(dispatchTaskId);

    const idemKey = key('adminDispatchAssign');
    const body = { merchantId, dueAt: '2026-10-10T12:00:00.000Z' };
    const assigned = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/dispatch-tasks/' + dispatchTaskId + '/assign',
      headers: { ...operatorAuth(), 'idempotency-key': idemKey },
      payload: body,
    });
    expect(assigned.statusCode).toBe(200);
    expect(assigned.json().data.task.status).toBe('assigned');
    expect(assigned.json().data.task.assignedMerchantId).toBe(merchantId);

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/dispatch-tasks/' + dispatchTaskId + '/assign',
      headers: { ...operatorAuth(), 'idempotency-key': idemKey },
      payload: body,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data.task.assignedMerchantId).toBe(merchantId);
  });

  it('GET /admin/products 与 PATCH /admin/products/:id 人工归类', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/admin/products?source=1688', headers: operatorAuth() });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.items.map((item: { productId: string }) => item.productId)).toContain(productId);

    const patched = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/products/' + productId,
      headers: { ...operatorAuth(), 'idempotency-key': key('adminPatchProduct') },
      payload: { categoryId, status: 'active' },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().data.product.categoryId).toBe(categoryId);
  });

  it('POST /admin/catalog/sync-jobs 与 reindex-jobs 入队', async () => {
    const missing = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/sync-jobs',
      headers: operatorAuth(),
      payload: { source: '1688', scope: 'itad-' + randomUUID().slice(0, 6), mode: 'incremental' },
    });
    expect(missing.statusCode).toBe(400);

    const scope = 'itad-' + randomUUID().slice(0, 6);
    const sync = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/sync-jobs',
      headers: { ...operatorAuth(), 'idempotency-key': key('adminCatalogSyncJob') },
      payload: { source: '1688', scope, mode: 'incremental' },
    });
    expect(sync.statusCode).toBe(200);
    expect(sync.json().data.status).toBe('queued');
    createdJobIds.push(sync.json().data.jobId as string);

    const full = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/sync-jobs',
      headers: { ...operatorAuth(), 'idempotency-key': key('adminCatalogSyncFull') },
      payload: { source: '1688', scope: 'itad-full-' + randomUUID().slice(0, 6), mode: 'full' },
    });
    expect(full.statusCode).toBe(400);
    expect(full.json().error.code).toBe('KTT_1000');

    const disabled = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/sync-jobs',
      headers: { ...operatorAuth(), 'idempotency-key': key('adminCatalogSyncDisabled') },
      payload: { source: 'pdd', scope: 'itad-pdd-' + randomUUID().slice(0, 6), mode: 'incremental' },
    });
    expect(disabled.statusCode).toBe(400);
    expect(disabled.json().error.code).toBe('KTT_1000');

    const reindex = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/reindex-jobs',
      headers: operatorAuth(),
      payload: { changedOnly: true },
    });
    expect(reindex.statusCode).toBe(200);
    createdJobIds.push(reindex.json().data.jobId as string);
  });

  it('GET /admin/conversations 与详情脱敏，并写入查看审计', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/admin/conversations', headers: operatorAuth() });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.items.map((item: { conversationId: string }) => item.conversationId)).toContain(conversationId);

    const detail = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/conversations/' + conversationId,
      headers: operatorAuth(),
    });
    expect(detail.statusCode).toBe(200);
    const data = detail.json().data;
    expect(data.messages.length).toBeGreaterThan(0);
    expect(data.messages[0].redactedText).toContain('[REDACTED_PHONE]');
    expect(data.intentEvents[0].intent).toBe('find_hotel');

    const auditCount = await repositories.auditLogs.listByResource('conversation', conversationId);
    expect(auditCount).toBeGreaterThanOrEqual(1);
  });

  it('GET /admin/analytics/overview 返回看板结构', async () => {
    // 窗口必须覆盖本用例自己造的数据；原先硬编码 2026-10 只有「历史库脏数据」才通过。
    const today = new Date().toISOString().slice(0, 10);
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/analytics/overview?from=' + today + '&to=' + today,
      headers: operatorAuth(),
    });
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.traffic).toBeTruthy();
    expect(Array.isArray(data.funnels)).toBe(true);
    expect(data.orders.hotel).toBeGreaterThanOrEqual(1);
    expect(data.revenue.gmvFen).toBeGreaterThanOrEqual(25000);
    expect(typeof data.aggregatedAt).toBe('string');
  });

  it('GET /admin/audit-logs 拒绝 operator（仅 super_admin）', async () => {
    const forbidden = await app.inject({ method: 'GET', url: '/api/v1/admin/audit-logs', headers: operatorAuth() });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('KTT_1002');

    const allowed = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/audit-logs?resourceType=conversation',
      headers: { authorization: 'Bearer ' + superAdminToken },
    });
    expect(allowed.statusCode).toBe(200);
    expect(Array.isArray(allowed.json().data.items)).toBe(true);
  });
});

describe('越权拒绝：商家角色对全部 §7.5 运营端点返回 KTT_1002', () => {
  const builders: Array<[string, () => { method: 'GET' | 'POST' | 'PATCH'; url: string; payload?: unknown }]> = [
    ['GET /admin/orders', () => ({ method: 'GET', url: '/api/v1/admin/orders?type=hotel' })],
    [
      'POST /admin/hotel-orders/:id/override',
      () => ({ method: 'POST', url: '/api/v1/admin/hotel-orders/' + hotelOrderId + '/override', payload: { action: 'confirm', reason: 'x' } }),
    ],
    ['GET /admin/dispatch-tasks', () => ({ method: 'GET', url: '/api/v1/admin/dispatch-tasks' })],
    [
      'POST /admin/dispatch-tasks/:id/assign',
      () => ({ method: 'POST', url: '/api/v1/admin/dispatch-tasks/' + dispatchTaskId + '/assign', payload: { merchantId, dueAt: '2026-10-10T12:00:00.000Z' } }),
    ],
    ['GET /admin/products', () => ({ method: 'GET', url: '/api/v1/admin/products' })],
    [
      'PATCH /admin/products/:id',
      () => ({ method: 'PATCH', url: '/api/v1/admin/products/' + productId, payload: { status: 'active' } }),
    ],
    [
      'POST /admin/catalog/sync-jobs',
      () => ({ method: 'POST', url: '/api/v1/admin/catalog/sync-jobs', payload: { source: '1688', scope: 'x', mode: 'full' } }),
    ],
    [
      'POST /admin/catalog/reindex-jobs',
      () => ({ method: 'POST', url: '/api/v1/admin/catalog/reindex-jobs', payload: { changedOnly: true } }),
    ],
    ['GET /admin/conversations', () => ({ method: 'GET', url: '/api/v1/admin/conversations' })],
    ['GET /admin/conversations/:id', () => ({ method: 'GET', url: '/api/v1/admin/conversations/' + conversationId })],
    ['GET /admin/analytics/overview', () => ({ method: 'GET', url: '/api/v1/admin/analytics/overview?from=2026-10-01&to=2026-10-31' })],
    ['GET /admin/audit-logs', () => ({ method: 'GET', url: '/api/v1/admin/audit-logs' })],
  ];

  it.each(builders)('越权拒绝：商家管理员请求 %s 返回 KTT_1002', async (_name, build) => {
    const request = build();
    const response = await app.inject({
      method: request.method,
      url: request.url,
      headers: { authorization: 'Bearer ' + merchantAdminToken, 'idempotency-key': randomUUID() },
      ...(request.payload !== undefined ? { payload: request.payload } : {}),
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('KTT_1002');
  });
});
