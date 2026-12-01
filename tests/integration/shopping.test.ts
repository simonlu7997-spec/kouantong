/**
 * 集成测试：代搜需求、报价选择、派单和履约状态机（ARCH_SPEC Task 16 / §7.3 / §7.4 / §7.7 / §10.5）
 *
 * 覆盖：
 *  - 非法状态迁移显式拒绝（KTT_2003）；报价过期 KTT_2101；无候选 KTT_2102；
 *  - 需求 -> 分层检索（与 Task 15 CatalogSearchService 真实对接）-> 报价 -> 选定 -> 派单；
 *  - 一个 request 仅一个 order（重复 select 幂等）；
 *  - 派单并发决策只有一个生效（原子状态条件更新）；
 *  - 履约状态机全链路 + 越权拒绝 + HTTP 幂等键。
 *
 * 用专用商品类目 + 专用前缀隔离数据，避免与并行测试文件互相污染（尤其商品池 FK）。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CatalogEmbeddingService,
  CatalogSearchService,
  computeContentHash,
  deriveKeywords,
  systemClock,
  type AppLocale,
} from '../../packages/domain-catalog/src/index.ts';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import {
  DISPATCH_TRANSITIONS,
  DispatchService,
  SHOPPING_ORDER_TRANSITIONS,
  ShoppingOrderService,
  ShoppingQuoteService,
  ShoppingRequestService,
  canOrderTransition,
  splitServiceFee,
  type CatalogSearchPort,
  type MerchantDirectoryPort,
} from '../../packages/domain-shopping/src/index.ts';
import { buildMerchantUseCases } from '../../apps/api/src/bootstrap/merchant.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildLeadUseCases } from '../../apps/api/src/bootstrap/lead.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';
import { StubEmbeddingProvider } from '../../packages/adapters/src/index.ts';
import { hashPassword } from '../../packages/domain-identity/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test', MARKETPLACE_PROVIDER: 'stub' });
const ID_PREFIX = 'it16-';
const CATEGORY_CODE = 'it16-shopping';
const LOCALES: AppLocale[] = ['zh-CN', 'ru-RU', 'kk-KZ'];

let context: DbContext;
let repositories: Repositories;
let embedder: StubEmbeddingProvider;
let embeddingService: CatalogEmbeddingService;
let catalogSearch: CatalogSearchService;
let categoryId: string;
let scopedSearch: CatalogSearchPort;
let requests: ShoppingRequestService;
let quotes: ShoppingQuoteService;
let orders: ShoppingOrderService;
let dispatch: DispatchService;
const createdMerchantIds: string[] = [];
const createdStaffIds: string[] = [];
const createdVisitorIds: string[] = [];
const createdProductIds: string[] = [];
const createdRequestIds: string[] = [];

function serviceBundle(search: CatalogSearchPort): {
  requests: ShoppingRequestService;
  quotes: ShoppingQuoteService;
  orders: ShoppingOrderService;
  dispatch: DispatchService;
} {
  const clock = systemClock;
  const ids = { next: () => randomUUID() };
  const merchants: MerchantDirectoryPort = {
    findById: (id) => repositories.merchants.findById(id),
    listActiveFulfillers: (limit) => repositories.merchants.listActiveFulfillers(limit),
  };
  const requestService = new ShoppingRequestService({
    requests: repositories.shoppingRequests,
    clock,
    ids,
    audit: repositories.auditLogs,
  });
  const quoteService = new ShoppingQuoteService({
    requests: repositories.shoppingRequests,
    quotes: repositories.shoppingQuotes,
    catalog: search,
    clock,
    ids,
    audit: repositories.auditLogs,
    serviceFeeRate: 0.05,
    estimatedShippingFen: 800,
    quoteTtlMinutes: 30,
  });
  const orderService = new ShoppingOrderService({
    requests: repositories.shoppingRequests,
    quotes: repositories.shoppingQuotes,
    orders: repositories.shoppingOrders,
    dispatch: repositories.dispatchTasks,
    merchants,
    clock,
    ids,
    audit: repositories.auditLogs,
    platformShare: 0.4,
  });
  const dispatchService = new DispatchService({
    dispatch: repositories.dispatchTasks,
    orders: repositories.shoppingOrders,
    clock,
    audit: repositories.auditLogs,
  });
  return { requests: requestService, quotes: quoteService, orders: orderService, dispatch: dispatchService };
}

function scopeCatalog(service: Pick<CatalogSearchService, 'search'>): CatalogSearchPort {
  return {
    async search(input) {
      return service.search({ query: input.query, locale: input.locale, limit: input.limit, categoryId });
    },
  };
}

async function seedProduct(suffix: string, titleZh: string, translations: Partial<Record<AppLocale, string>>): Promise<string> {
  const result = await repositories.products.upsert({
    sourcePlatform: '1688',
    sourceProductId: ID_PREFIX + suffix,
    titleZh,
    sourceUrl: 'https://detail.1688.com/offer/' + ID_PREFIX + suffix,
    minPriceFen: 12000,
    maxPriceFen: 15000,
    sellerName: '测试供货商',
    categoryId,
  });
  const id = result.record.id;
  createdProductIds.push(id);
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
  await embeddingService.index({ productIds: [id], locales: LOCALES });
  return id;
}

async function newVisitorId(): Promise<string> {
  const visitor = await repositories.visitors.create({ locale: 'ru-RU' });
  createdVisitorIds.push(visitor.id);
  return visitor.id;
}

async function createFulfiller(prefix: string): Promise<string> {
  const merchant = await repositories.merchants.create({
    category: 'shopping_fulfiller',
    legalName: prefix + '履约有限公司',
    displayName: prefix + '履约商',
    addressText: '霍尔果斯市合作中心',
    status: 'active',
    // 代搜履约只认能力标记，不认类目（category 只说明「是什么店」）。
    featureTags: ['internal:dispatchable'],
  });
  createdMerchantIds.push(merchant.id);
  await context.pool.query('UPDATE merchants SET alipay_account_ref = $1 WHERE id = $2', ['2088' + prefix, merchant.id]);
  return merchant.id;
}

async function createStaff(merchantId: string, role: 'merchant_admin' | 'merchant_staff'): Promise<{ username: string; password: string }> {
  const username = 'it16-' + randomUUID().slice(0, 8);
  const password = 'ItShop!2026';
  const staff = await repositories.staffUsers.create({
    username,
    passwordHash: hashPassword(password),
    role,
    displayName: '代搜履约管理员',
    merchantId,
  });
  createdStaffIds.push(staff.id);
  return { username, password };
}

async function createRequest(visitorId: string, text: string, locale: AppLocale = 'ru-RU') {
  const result = await requests.createRequest({ visitorId, locale, originalText: text });
  createdRequestIds.push(result.request.id);
  return result.request;
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 12, applicationName: 'ktt-it-shopping' });
  repositories = createRepositories(context.db);
  embedder = new StubEmbeddingProvider();
  embeddingService = new CatalogEmbeddingService({
    products: repositories.products,
    translations: repositories.productTranslations,
    embedder,
    clock: systemClock,
    embeddingModel: 'stub-bge-m3',
  });
  catalogSearch = new CatalogSearchService({
    search: repositories.catalogSearch,
    products: repositories.products,
    translations: repositories.productTranslations,
    embeddings: embeddingService,
    clock: systemClock,
    minLocalResults: 1,
  });
  categoryId = (await repositories.productCategories.ensure({ code: CATEGORY_CODE, nameZh: '集成测试-代搜' })).id;
  scopedSearch = scopeCatalog(catalogSearch);
  ({ requests, quotes, orders, dispatch } = serviceBundle(scopedSearch));
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (createdRequestIds.length > 0) {
    await context.pool.query(
      'DELETE FROM dispatch_tasks WHERE shopping_order_id IN (SELECT id FROM shopping_orders WHERE shopping_request_id = ANY($1::uuid[]))',
      [createdRequestIds],
    );
    await context.pool.query('DELETE FROM shopping_orders WHERE shopping_request_id = ANY($1::uuid[])', [createdRequestIds]);
    await context.pool.query('DELETE FROM shopping_quotes WHERE shopping_request_id = ANY($1::uuid[])', [createdRequestIds]);
    await context.pool.query('DELETE FROM shopping_requests WHERE id = ANY($1::uuid[])', [createdRequestIds]);
  }
  if (createdProductIds.length > 0) {
    await context.pool.query('DELETE FROM product_translations WHERE product_id = ANY($1::uuid[])', [createdProductIds]);
    await context.pool.query('DELETE FROM products WHERE id = ANY($1::uuid[])', [createdProductIds]);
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
  await context.pool.query('DELETE FROM product_categories WHERE code = $1', [CATEGORY_CODE]);
  await context.close();
});

describe('代搜状态机（§7.7）', () => {
  it('状态机非法迁移被显式拒绝（canTransition=false）', () => {
    expect(canOrderTransition('pending_payment', 'paid')).toBe(true);
    expect(canOrderTransition('paid', 'merchant_ordering')).toBe(true);
    expect(canOrderTransition('ready_for_pickup', 'delivered')).toBe(true);
    expect(canOrderTransition('pending_payment', 'merchant_ordering')).toBe(false);
    expect(canOrderTransition('delivered', 'refund_pending')).toBe(false);
    expect(canOrderTransition('cancelled', 'paid')).toBe(false);
    expect(SHOPPING_ORDER_TRANSITIONS.delivered).toHaveLength(0);
    expect(DISPATCH_TRANSITIONS.completed).toHaveLength(0);
  });

  it('服务费拆分恒等式：platformFee + fulfillerFee = serviceFee（§6.3 规则 7）', () => {
    const split = splitServiceFee({ goodsAmountFen: 12000, shippingAmountFen: 800, serviceFeeFen: 640, platformShare: 0.4 });
    expect(split.platformFeeFen).toBe(256);
    expect(split.fulfillerFeeFen).toBe(384);
    expect(split.platformFeeFen + split.fulfillerFeeFen).toBe(split.serviceFeeFen);
    expect(split.totalPayableFen).toBe(12000 + 800 + 640);
  });
});

describe('代搜全链路（真实 PostgreSQL + Task 15 检索）', () => {
  it('需求 -> 向量检索 -> 报价 -> 选定 -> 派单；重复 select 幂等', async () => {
    const thermos = await seedProduct('s1', '保温杯', { 'ru-RU': 'термос для воды', 'kk-KZ': 'су термосы' });
    const visitorId = await newVisitorId();
    const fulfillerId = await createFulfiller('it16f' + randomUUID().slice(0, 4));
    const request = await createRequest(visitorId, 'термос для воды');
    expect(request.status).toBe('searching');

    const search = await quotes.search({ visitorId, requestId: request.id, refresh: false });
    expect(search.searchMode).toBe('vector');
    expect(search.quotes.length).toBeGreaterThanOrEqual(1);
    expect(search.quotes[0]?.productId).toBe(thermos);
    expect(search.quotes[0]?.totalFen).toBe((search.quotes[0]?.itemPriceFen ?? 0) + 800 + (search.quotes[0]?.serviceFeeFen ?? 0));
    expect(search.request.status).toBe('quoted');

    const quote = search.quotes[0]!;
    const selected = await orders.selectQuote({
      visitorId,
      requestId: request.id,
      quoteId: quote.id,
      preferredFulfillerMerchantId: fulfillerId,
    });
    expect(selected.created).toBe(true);
    expect(selected.order.status).toBe('pending_payment');
    expect(selected.order.fulfillerMerchantId).toBe(fulfillerId);
    expect(selected.order.paymentMode).toBe('alipay_split');
    expect(selected.dispatchTask.status).toBe('assigned');

    const storedRequest = await repositories.shoppingRequests.findById(request.id);
    expect(storedRequest?.status).toBe('dispatched');
    const markedQuote = await repositories.shoppingQuotes.findById(quote.id);
    expect(markedQuote?.selectedAt).not.toBeNull();

    const repeat = await orders.selectQuote({ visitorId, requestId: request.id, quoteId: quote.id });
    expect(repeat.created).toBe(false);
    expect(repeat.order.id).toBe(selected.order.id);
  });

  it('未支付订单推进履约 -> KTT_2003；报价过期 -> KTT_2101；无候选 -> KTT_2102', async () => {
    await seedProduct('s2', '车载支架', { 'ru-RU': 'держатель', 'kk-KZ': 'тұтқа' });
    const visitorId = await newVisitorId();
    const fulfillerId = await createFulfiller('it16g' + randomUUID().slice(0, 4));
    const request = await createRequest(visitorId, 'держатель');
    const search = await quotes.search({ visitorId, requestId: request.id, refresh: false });
    const selected = await orders.selectQuote({
      visitorId,
      requestId: request.id,
      quoteId: search.quotes[0]!.id,
      preferredFulfillerMerchantId: fulfillerId,
    });

    await expect(
      orders.merchantUpdateStatus({
        merchantId: fulfillerId,
        orderId: selected.order.id,
        status: 'merchant_ordering',
        version: selected.order.version,
      }),
    ).rejects.toMatchObject({ code: 'KTT_2003' });

    await expect(orders.confirmDelivery({ visitorId, orderId: selected.order.id })).rejects.toMatchObject({
      code: 'KTT_2003',
    });

    // 报价过期：全新需求 + 负 TTL 报价服务 -> KTT_2101
    const expiredVisitorId = await newVisitorId();
    const expiredRequest = await createRequest(expiredVisitorId, 'держатель');
    const expiredQuotes = new ShoppingQuoteService({
      requests: repositories.shoppingRequests,
      quotes: repositories.shoppingQuotes,
      catalog: scopedSearch,
      clock: systemClock,
      ids: { next: () => randomUUID() },
      quoteTtlMinutes: -1,
    });
    const expiredSearch = await expiredQuotes.search({ visitorId: expiredVisitorId, requestId: expiredRequest.id, refresh: true });
    expect(expiredSearch.reused).toBe(false);
    expect(expiredSearch.quotes[0]!.expiresAt.getTime()).toBeLessThan(Date.now());
    await expect(
      orders.selectQuote({ visitorId: expiredVisitorId, requestId: expiredRequest.id, quoteId: expiredSearch.quotes[0]!.id }),
    ).rejects.toMatchObject({ code: 'KTT_2101' });

    // 无候选：不存在查询 + 关闭官方兜底
    const missingVisitorId = await newVisitorId();
    const missingRequest = await createRequest(missingVisitorId, '完全不存在商品xyz123');
    await expect(
      quotes.search({ visitorId: missingVisitorId, requestId: missingRequest.id, refresh: false }),
    ).rejects.toMatchObject({ code: 'KTT_2102' });
  });

  it('派单并发决策只有一个生效；相同决定重复幂等', async () => {
    await seedProduct('s3', '货车坐垫', { 'ru-RU': 'подушка', 'kk-KZ': 'жастық' });
    const visitorId = await newVisitorId();
    const fulfillerId = await createFulfiller('it16h' + randomUUID().slice(0, 4));
    const request = await createRequest(visitorId, 'подушка');
    const search = await quotes.search({ visitorId, requestId: request.id, refresh: false });
    const selected = await orders.selectQuote({
      visitorId,
      requestId: request.id,
      quoteId: search.quotes[0]!.id,
      preferredFulfillerMerchantId: fulfillerId,
    });
    const taskId = selected.dispatchTask.id;

    const results = await Promise.allSettled([
      dispatch.decide({ merchantId: fulfillerId, dispatchTaskId: taskId, accepted: true, actorId: randomUUID() }),
      dispatch.decide({ merchantId: fulfillerId, dispatchTaskId: taskId, accepted: false, reason: '无货', actorId: randomUUID() }),
    ]);
    const fulfilled = results.filter((item) => item.status === 'fulfilled');
    const rejected = results.filter((item) => item.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const rejection = rejected[0] as PromiseRejectedResult;
    expect((rejection.reason as { code?: string }).code).toBe('KTT_2003');

    const decided = (fulfilled[0] as PromiseFulfilledResult<{ task: { status: string } }>).value;
    const repeat = await dispatch.decide({
      merchantId: fulfillerId,
      dispatchTaskId: taskId,
      accepted: decided.task.status === 'accepted',
      actorId: randomUUID(),
    });
    expect(repeat.task.status).toBe(decided.task.status);
  });

  it('履约状态机全链路：paid -> ... -> delivered；交付确认幂等；越权拒绝', async () => {
    await seedProduct('s4', '对讲机', { 'ru-RU': 'рация', 'kk-KZ': 'рация' });
    const visitorId = await newVisitorId();
    const fulfillerId = await createFulfiller('it16i' + randomUUID().slice(0, 4));
    const otherFulfillerId = await createFulfiller('it16j' + randomUUID().slice(0, 4));
    const request = await createRequest(visitorId, 'рация');
    const search = await quotes.search({ visitorId, requestId: request.id, refresh: false });
    const selected = await orders.selectQuote({
      visitorId,
      requestId: request.id,
      quoteId: search.quotes[0]!.id,
      preferredFulfillerMerchantId: fulfillerId,
    });

    await dispatch.decide({
      merchantId: fulfillerId,
      dispatchTaskId: selected.dispatchTask.id,
      accepted: true,
      actorId: randomUUID(),
    });

    await expect(
      orders.merchantUpdateStatus({
        merchantId: otherFulfillerId,
        orderId: selected.order.id,
        status: 'merchant_ordering',
        version: selected.order.version,
      }),
    ).rejects.toMatchObject({ code: 'KTT_1002' });

    const paid = await orders.markPaid({ orderId: selected.order.id });
    expect(paid.status).toBe('paid');

    const steps = ['merchant_ordering', 'shipped_to_merchant', 'received_by_merchant', 'ready_for_pickup'] as const;
    let current = paid;
    for (const status of steps) {
      current = await orders.merchantUpdateStatus({
        merchantId: fulfillerId,
        orderId: selected.order.id,
        status,
        version: current.version,
      });
      expect(current.status).toBe(status);
    }

    const delivered = await orders.confirmDelivery({ visitorId, orderId: selected.order.id });
    expect(delivered.status).toBe('delivered');
    const repeat = await orders.confirmDelivery({ visitorId, orderId: selected.order.id });
    expect(repeat.status).toBe('delivered');

    const storedRequest = await repositories.shoppingRequests.findById(request.id);
    expect(storedRequest?.status).toBe('closed');
    const task = await repositories.dispatchTasks.findByOrderId(selected.order.id);
    expect(task?.status).toBe('completed');

    await expect(
      orders.getOrderForVisitor({ visitorId: await newVisitorId(), orderId: selected.order.id }),
    ).rejects.toMatchObject({ code: 'KTT_1002' });
  });
});

describe('代搜 HTTP 契约（§7.3 / §7.4）', () => {
  it('幂等创建需求、检索、选定、商家推进与看板', async () => {
    await seedProduct('h1', '保暖手套', { 'ru-RU': 'перчатки', 'kk-KZ': 'қолғап' });
    const httpContext = createDbContext({ connectionString: env.DATABASE_URL, max: 8, applicationName: 'ktt-it-shopping-http' });
    const httpRepositories = createRepositories(httpContext.db);
    const httpMerchant = buildMerchantUseCases({ env, repositories: httpRepositories });
    const identity = buildIdentityUseCases({ env, repositories: httpRepositories });
    const httpEmbedding = new CatalogEmbeddingService({
      products: httpRepositories.products,
      translations: httpRepositories.productTranslations,
      embedder,
      clock: systemClock,
      embeddingModel: 'stub-bge-m3',
    });
    const httpCatalogSearch = new CatalogSearchService({
      search: httpRepositories.catalogSearch,
      products: httpRepositories.products,
      translations: httpRepositories.productTranslations,
      embeddings: httpEmbedding,
      clock: systemClock,
      minLocalResults: 1,
    });
    const fulfillerId = await createFulfiller('it16k' + randomUUID().slice(0, 4));
    const { username, password } = await createStaff(fulfillerId, 'merchant_admin');
    const bundle = serviceBundle(scopeCatalog(httpCatalogSearch));
    const app = await buildServer({
      env,
      context: httpContext,
      identity,
      merchant: httpMerchant,
      shopping: bundle,
      lead: buildLeadUseCases({ env, repositories: httpRepositories }),
      idempotency: httpRepositories.idempotency,
    });
    await app.ready();
    try {
      const session = await app.inject({ method: 'POST', url: '/api/v1/sessions/anonymous', payload: { locale: 'ru-RU', channel: 'h5' } });
      const cookie = String(session.headers['set-cookie']).split(';')[0] ?? '';

      const key = randomUUID();
      const payload = { locale: 'ru-RU', originalText: 'перчатки' };
      const created = await app.inject({ method: 'POST', url: '/api/v1/shopping/requests', headers: { cookie, 'idempotency-key': key }, payload });
      expect(created.statusCode).toBe(200);
      const requestId = created.json().data.requestId as string;
      createdRequestIds.push(requestId);

      const replay = await app.inject({ method: 'POST', url: '/api/v1/shopping/requests', headers: { cookie, 'idempotency-key': key }, payload });
      expect(replay.statusCode).toBe(200);
      expect(replay.json().data.requestId).toBe(requestId);

      const conflict = await app.inject({
        method: 'POST',
        url: '/api/v1/shopping/requests',
        headers: { cookie, 'idempotency-key': key },
        payload: { ...payload, originalText: 'другой товар' },
      });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().error.code).toBe('KTT_1004');

      const search = await app.inject({
        method: 'POST',
        url: '/api/v1/shopping/requests/' + requestId + '/search',
        headers: { cookie },
        payload: { refresh: false },
      });
      expect(search.statusCode).toBe(200);
      expect(search.json().data.searchMode).toBe('vector');
      const quoteId = search.json().data.quotes[0].quoteId as string;

      const select = await app.inject({
        method: 'POST',
        url: '/api/v1/shopping/requests/' + requestId + '/select',
        headers: { cookie, 'idempotency-key': randomUUID() },
        payload: { quoteId, preferredFulfillerMerchantId: fulfillerId },
      });
      expect(select.statusCode).toBe(200);
      const orderId = select.json().data.shoppingOrder.orderId as string;
      expect(select.json().data.dispatchTask.status).toBe('assigned');

      const detail = await app.inject({ method: 'GET', url: '/api/v1/shopping-orders/' + orderId, headers: { cookie } });
      expect(detail.statusCode).toBe(200);
      expect(detail.json().data.quote.quoteId).toBe(quoteId);
      const version = detail.json().data.order.version as number;

      await bundle.orders.markPaid({ orderId });

      const login = await app.inject({ method: 'POST', url: '/api/v1/staff/auth/login', payload: { username, password } });
      expect(login.statusCode).toBe(200);
      const auth = { authorization: 'Bearer ' + (login.json().data.accessToken as string) };

      const tasks = await app.inject({ method: 'GET', url: '/api/v1/merchant/dispatch-tasks', headers: auth });
      expect(tasks.statusCode).toBe(200);
      expect(tasks.json().data.items.map((item: { shoppingOrderId: string }) => item.shoppingOrderId)).toContain(orderId);

      const accept = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/dispatch-tasks/' + (select.json().data.dispatchTask.dispatchTaskId as string) + '/accept',
        headers: auth,
        payload: { accepted: true },
      });
      expect(accept.statusCode).toBe(200);
      expect(accept.json().data.task.status).toBe('accepted');

      const advance = await app.inject({
        method: 'PATCH',
        url: '/api/v1/merchant/shopping-orders/' + orderId + '/status',
        headers: { ...auth, 'idempotency-key': randomUUID() },
        payload: { status: 'merchant_ordering', version: version + 1 },
      });
      expect(advance.statusCode).toBe(200);
      expect(advance.json().data.order.status).toBe('merchant_ordering');

      const dashboard = await app.inject({ method: 'GET', url: '/api/v1/merchant/dashboard?from=2026-01-01&to=2026-12-31', headers: auth });
      expect(dashboard.statusCode).toBe(200);
      expect(dashboard.json().data).toMatchObject({ views: expect.any(Number), leads: expect.any(Number), conversionRate: expect.any(Number) });
    } finally {
      await app.close();
    }
  });
});
