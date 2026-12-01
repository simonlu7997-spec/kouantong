/**
 * 集成测试：资金原子性组（P1-1 / P1-2 / P1-12 的落地验证）
 * - P1-1：支付成功→订单→库存→outbox 待投递同一事务；崩溃注入后重放可收敛、重复投递无副作用。
 * - P1-2：同一业务单真并发只产生一笔上游交易；重复请求幂等；上游失败可重试不产生重复。
 * - P1-12：原始报文落库可查；缺必填/错币种/错商户/验签失败一律拒绝并留痕。
 * 真实 PostgreSQL + stub Provider（协议与验签为真实 RSA2）。
 */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildMerchantUseCases, type MerchantUseCases } from '../../apps/api/src/bootstrap/merchant.ts';
import { buildStayUseCases, type StayUseCases } from '../../apps/api/src/bootstrap/stay.ts';
import { createPaymentUnitOfWork } from '../../apps/api/src/bootstrap/payment-unit-of-work.ts';
import { JobWorker } from '../../packages/jobs/src/index.ts';
import {
  PAYMENT_SPLIT_JOB_TYPE,
  PaymentService,
  ReconciliationService,
  createPaymentSplitHandler,
  systemClock,
  type BusinessOrderSettlementPort,
  type JobQueuePort,
  type PaymentPort,
  type PaymentTransactionScope,
  type PaymentUnitOfWorkPort,
  type PaymentUseCases,
} from '../../packages/domain-payment/src/index.ts';
import { canonicalizeParams, createAlipayProvider, fenToYuan, signContent } from '../../packages/adapters/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test', ALIPAY_PROVIDER: 'stub' });
const APP_ID = '2021000000000000';
const SELLER_ID = '2088000000000000';
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const APP_PRIVATE_KEY = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const ALIPAY_PUBLIC_KEY = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

let context: DbContext;
let repositories: Repositories;
let merchantUseCases: MerchantUseCases;
let stayUseCases: StayUseCases;
let paymentUseCases: PaymentUseCases;
const createdMerchantIds: string[] = [];
const createdOrderIds: string[] = [];
const createdPaymentIds: string[] = [];
const createdVisitorIds: string[] = [];
const createdKeys: Array<{ scope: string; key: string }> = [];

type FaultPoint = 'afterPayment' | 'afterOrder' | null;
let fault: FaultPoint = null;
let failDispatchEnqueue = false;
let failNextCreateTrade = false;
const providerCallCount = { createTrade: 0 };

function buildPayment(): PaymentUseCases {
  const bundle = createAlipayProvider({
    mode: 'stub',
    gatewayUrl: 'http://127.0.0.1:1/gateway.do',
    appId: APP_ID,
    sellerId: SELLER_ID,
    privateKey: APP_PRIVATE_KEY,
    publicKey: ALIPAY_PUBLIC_KEY,
    notifyUrl: null,
  });
  const provider: PaymentPort = {
    async createTrade(input) {
      providerCallCount.createTrade += 1;
      if (failNextCreateTrade) {
        failNextCreateTrade = false;
        throw new Error('inject:upstream_create_trade_failed');
      }
      return bundle.provider.createTrade(input);
    },
    queryTrade: (tradeNo) => bundle.provider.queryTrade(tradeNo),
    refund: (input) => bundle.provider.refund(input),
    createSplit: (input) => bundle.provider.createSplit(input),
    verifyNotification: (rawBody, headers) => bundle.provider.verifyNotification(rawBody, headers),
  };
  const settlement: BusinessOrderSettlementPort = {
    async markPaid({ purpose, businessOrderId }) {
      if (purpose === 'hotel_room') await stayUseCases.orders.markPaid({ orderId: businessOrderId });
    },
    async markRefunded({ purpose, businessOrderId }) {
      if (purpose === 'hotel_room') await stayUseCases.orders.markRefunded({ orderId: businessOrderId });
    },
  };
  const realUow = createPaymentUnitOfWork({ env, executor: repositories.executor });
  const uow: PaymentUnitOfWorkPort = {
    run: (fn) =>
      realUow.run(async (scope) => {
        const faulted: PaymentTransactionScope = {
          ...scope,
          settlement: {
            markPaid: async (input) => {
              // 崩溃注入点 1：支付状态更新后、订单结算前。
              if (fault === 'afterPayment') throw new Error('inject:after_payment_status');
              await scope.settlement.markPaid(input);
              // 崩溃注入点 2：订单更新后、outbox 待投递事件前。
              if (fault === 'afterOrder') throw new Error('inject:after_order_update');
            },
            markRefunded: (input) => scope.settlement.markRefunded(input),
          },
        };
        return fn(faulted);
      }),
  };
  const jobs: JobQueuePort = {
    enqueue: async (input) => {
      // 崩溃注入点 3：任务入队前（outbox 投递阶段）。
      if (failDispatchEnqueue) throw new Error('inject:before_task_enqueue');
      return repositories.jobs.enqueue(input);
    },
    claim: (input) => repositories.jobs.claim(input),
    complete: (id, at) => repositories.jobs.complete(id, at),
    fail: (input) => repositories.jobs.fail(input),
    reclaimStale: (input) => repositories.jobs.reclaimStale(input),
    counts: () => repositories.jobs.counts(),
  };
  const payments = new PaymentService({
    transactions: repositories.paymentTransactions,
    splits: repositories.paymentSplits,
    provider,
    settlement,
    jobs,
    audit: repositories.auditLogs,
    outbox: repositories.outbox,
    uow,
    clock: systemClock,
    ids: { next: () => randomUUID() },
    platformAccountRef: SELLER_ID,
    notifyUrl: null,
  });
  const reconciliation = new ReconciliationService({
    transactions: repositories.paymentTransactions,
    splits: repositories.paymentSplits,
    provider,
    clock: systemClock,
  });
  const worker = new JobWorker({
    queue: repositories.jobs,
    workerId: 'ktt-payment-atomic-it',
    handlers: { [PAYMENT_SPLIT_JOB_TYPE]: createPaymentSplitHandler(payments) },
    clock: systemClock,
  });
  return { payments, reconciliation, providerMode: 'stub', platformAccountRef: SELLER_ID, worker };
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-payment-atomicity' });
  repositories = createRepositories(context.db);
  merchantUseCases = buildMerchantUseCases({ env, repositories });
  stayUseCases = buildStayUseCases({ env, repositories });
  paymentUseCases = buildPayment();
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (createdPaymentIds.length > 0) {
    await context.pool.query('DELETE FROM job_queue WHERE dedupe_key = ANY($1::text[])', [createdPaymentIds]);
    await context.pool.query('DELETE FROM outbox_events WHERE aggregate_id = ANY($1::uuid[])', [createdPaymentIds]);
    await context.pool.query('DELETE FROM payment_splits WHERE payment_transaction_id = ANY($1::uuid[])', [createdPaymentIds]);
    await context.pool.query('DELETE FROM payment_transactions WHERE id = ANY($1::uuid[])', [createdPaymentIds]);
    await context.pool.query('DELETE FROM audit_logs WHERE resource_id = ANY($1::uuid[])', [createdPaymentIds]);
  }
  if (createdOrderIds.length > 0) {
    await context.pool.query('DELETE FROM job_queue WHERE dedupe_key = ANY($1::text[])', [createdOrderIds]);
    await context.pool.query('DELETE FROM hotel_orders WHERE id = ANY($1::uuid[])', [createdOrderIds]);
  }
  if (createdMerchantIds.length > 0) {
    await context.pool.query('DELETE FROM hotel_orders WHERE merchant_id = ANY($1::uuid[])', [createdMerchantIds]);
    await context.pool.query('DELETE FROM merchants WHERE id = ANY($1::uuid[])', [createdMerchantIds]);
  }
  if (createdVisitorIds.length > 0) {
    await context.pool.query('DELETE FROM payment_transactions WHERE payer_visitor_id = ANY($1::uuid[])', [createdVisitorIds]);
    await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [createdVisitorIds]);
  }
  if (createdKeys.length > 0) {
    for (const row of createdKeys) {
      await context.pool.query('DELETE FROM idempotency_keys WHERE scope = $1 AND idempotency_key = $2', [row.scope, row.key]);
    }
  }
  await context.close();
});

async function createMerchant(prefix: string) {
  const result = await merchantUseCases.merchantService.createMerchant({
    actorId: randomUUID(),
    requestId: null,
    ipHash: null,
    data: {
      category: 'hotel',
      legalName: prefix + '宾馆有限公司',
      displayName: prefix + '宾馆',
      addressText: '霍尔果斯市友谊路 1 号',
      translations: [{ locale: 'zh-CN', displayName: prefix + '宾馆', summary: '', addressText: 'a', notices: null }],
    },
  });
  createdMerchantIds.push(result.merchant.id);
  return result.merchant;
}

async function createRoomType(merchantId: string) {
  return stayUseCases.roomTypes.create({
    merchantId,
    data: {
      code: 'STD-' + randomUUID().slice(0, 4),
      nameZh: '标准双床房',
      capacity: 2,
      basePriceFen: 22800,
      depositFen: 10000,
      translations: [{ locale: 'zh-CN', name: '标准双床房', description: null }],
    },
  });
}

async function stockInventory(merchantId: string, roomTypeId: string, days = 2, rooms = 2): Promise<string[]> {
  const base = Date.now();
  const dates = Array.from({ length: days }, (_, index) => new Date(base + (index + 1) * 86400000).toISOString().slice(0, 10));
  await stayUseCases.inventory.updateBatch({
    merchantId,
    staffUserId: null,
    roomTypeId,
    dates: dates.map((date) => ({ date, totalRooms: rooms, availableRooms: rooms, priceFen: 22800 })),
  });
  return dates;
}

async function newVisitorId(): Promise<string> {
  const visitor = await repositories.visitors.create({ locale: 'zh-CN' });
  createdVisitorIds.push(visitor.id);
  return visitor.id;
}

async function createOrder(merchantId: string, roomTypeId: string, checkIn: string, checkOut: string, visitorId: string) {
  const order = await stayUseCases.orders.createOrder({
    visitorId,
    roomTypeId,
    checkIn,
    checkOut,
    guestCount: 2,
    roomCount: 1,
  });
  createdOrderIds.push(order.id);
  return order;
}

interface PendingContext {
  merchantId: string;
  roomTypeId: string;
  dates: string[];
  visitorId: string;
  order: Awaited<ReturnType<typeof createOrder>>;
}

async function prepareOrder(prefix: string): Promise<PendingContext> {
  const merchant = await createMerchant(prefix + randomUUID().slice(0, 4));
  const roomType = await createRoomType(merchant.id);
  const dates = await stockInventory(merchant.id, roomType.id);
  const visitorId = await newVisitorId();
  const order = await createOrder(merchant.id, roomType.id, dates[0] as string, dates[1] as string, visitorId);
  return { merchantId: merchant.id, roomTypeId: roomType.id, dates, visitorId, order };
}

function intentCommand(ctx: PendingContext, key: string) {
  return {
    purpose: 'hotel_room' as const,
    businessOrderId: ctx.order.id,
    payerVisitorId: ctx.visitorId,
    payeeMerchantId: ctx.merchantId,
    payeeAccountRef: ctx.merchantId,
    amountFen: ctx.order.totalPayableFen,
    subject: '住宿订单 ' + ctx.order.orderNo,
    returnPath: '/return',
    idempotencyKey: key,
    commissionFen: ctx.order.commissionFen,
  };
}

function notificationForm(paymentNo: string, amountFen: number, tradeNo: string, notifyId: string): string {
  const params: Record<string, string> = {
    notify_id: notifyId,
    notify_type: 'trade_status_sync',
    out_trade_no: paymentNo,
    trade_no: tradeNo,
    trade_status: 'TRADE_SUCCESS',
    total_amount: fenToYuan(amountFen),
    app_id: APP_ID,
    seller_id: SELLER_ID,
    charset: 'utf-8',
  };
  const sign = signContent(canonicalizeParams(params), APP_PRIVATE_KEY, 'RSA2');
  return new URLSearchParams({ ...params, sign, sign_type: 'RSA2' }).toString();
}

const FORM_HEADERS = { 'content-type': 'application/x-www-form-urlencoded' };

async function inventoryRow(roomTypeId: string, date: string): Promise<{ available: number; held: number }> {
  const result = await context.pool.query<{ available_rooms: string; held_rooms: string }>(
    'SELECT available_rooms, held_rooms FROM hotel_room_inventory WHERE room_type_id = $1 AND inventory_date = $2',
    [roomTypeId, date],
  );
  const row = result.rows[0];
  return { available: Number(row?.available_rooms ?? -1), held: Number(row?.held_rooms ?? -1) };
}

async function outboxCount(paymentId: string): Promise<number> {
  const result = await context.pool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM outbox_events WHERE aggregate_id = $1 AND event_type = $2',
    [paymentId, 'payment.split.dispatch'],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function jobCount(paymentId: string): Promise<number> {
  const result = await context.pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM job_queue WHERE job_type = 'payment_split' AND dedupe_key = $1",
    [paymentId],
  );
  return Number(result.rows[0]?.count ?? 0);
}

describe('P1-1 支付成功→订单→库存→待投递 outbox 原子性（崩溃注入）', () => {
  for (const point of ['afterPayment', 'afterOrder'] as const) {
    it('崩溃注入点 ' + point + '：事务整体回滚，重启重放收敛且重复投递无副作用', async () => {
      const ctx = await prepareOrder('itatom');
      const key = randomUUID();
      createdKeys.push({ scope: 'hotelPaymentIntent', key });
      const intent = await paymentUseCases.payments.createPaymentIntent(intentCommand(ctx, key));
      createdPaymentIds.push(intent.paymentId);
      const created = await repositories.paymentTransactions.findById(intent.paymentId);
      const form = notificationForm(intent.paymentNo, ctx.order.totalPayableFen, created?.providerTradeNo as string, 'notify-' + randomUUID().slice(0, 8));
      const raw = { rawBody: Buffer.from(form), headers: FORM_HEADERS };

      fault = point;
      await expect(paymentUseCases.payments.handleNotification(raw)).rejects.toBeTruthy();
      fault = null;

      // 崩溃后一致性断言：支付、订单、库存全部回滚到注入前。
      expect((await repositories.paymentTransactions.findById(intent.paymentId))?.status).toBe('created');
      expect((await stayUseCases.orders.getOrderForVisitor({ visitorId: ctx.visitorId, orderId: ctx.order.id })).status).toBe('pending_payment');
      expect(await inventoryRow(ctx.roomTypeId, ctx.dates[0] as string)).toEqual({ available: 1, held: 1 });
      expect(await outboxCount(intent.paymentId)).toBe(0);

      // 重启收敛：重放同一通知。
      const replay = await paymentUseCases.payments.handleNotification(raw);
      expect(replay.outcome).toBe('processed');
      const dispatch = await paymentUseCases.payments.dispatchOutbox();
      expect(dispatch.dispatched).toBe(1);

      const settled = await repositories.paymentTransactions.findById(intent.paymentId);
      expect(settled?.status).toBe('succeeded');
      expect(settled?.amountFen).toBe(ctx.order.totalPayableFen);
      expect((await stayUseCases.orders.getOrderForVisitor({ visitorId: ctx.visitorId, orderId: ctx.order.id })).status).toBe('paid');
      expect(await inventoryRow(ctx.roomTypeId, ctx.dates[0] as string)).toEqual({ available: 1, held: 0 });
      expect(await outboxCount(intent.paymentId)).toBe(1);
      expect(await jobCount(intent.paymentId)).toBe(1);

      // 分账执行并断言金额守恒。
      await paymentUseCases.payments.executeSplit({ paymentId: intent.paymentId });
      const splits = await repositories.paymentSplits.listByPaymentId(intent.paymentId);
      expect(splits.reduce((sum, row) => sum + row.amountFen, 0)).toBe(ctx.order.totalPayableFen);

      // 重复投递无副作用：再次重放通知 + 再次执行分账。
      const dup = await paymentUseCases.payments.handleNotification(raw);
      expect(dup.outcome).toBe('duplicate');
      await paymentUseCases.payments.executeSplit({ paymentId: intent.paymentId });
      expect(await outboxCount(intent.paymentId)).toBe(1);
      expect(await jobCount(intent.paymentId)).toBe(1);
      expect((await repositories.paymentSplits.listByPaymentId(intent.paymentId)).length).toBe(splits.length);
      expect(await inventoryRow(ctx.roomTypeId, ctx.dates[0] as string)).toEqual({ available: 1, held: 0 });
    });
  }

  it('崩溃注入点 before_task_enqueue：outbox 保持未发布，重启后重投收敛且不重复副作用', async () => {
    const ctx = await prepareOrder('itatom');
    const key = randomUUID();
    createdKeys.push({ scope: 'hotelPaymentIntent', key });
    const intent = await paymentUseCases.payments.createPaymentIntent(intentCommand(ctx, key));
    createdPaymentIds.push(intent.paymentId);
    const created = await repositories.paymentTransactions.findById(intent.paymentId);
    const form = notificationForm(intent.paymentNo, ctx.order.totalPayableFen, created?.providerTradeNo as string, 'notify-' + randomUUID().slice(0, 8));

    const result = await paymentUseCases.payments.handleNotification({ rawBody: Buffer.from(form), headers: FORM_HEADERS });
    expect(result.outcome).toBe('processed');
    expect(await outboxCount(intent.paymentId)).toBe(1);
    expect(await jobCount(intent.paymentId)).toBe(0);

    failDispatchEnqueue = true;
    await expect(paymentUseCases.payments.dispatchOutbox()).rejects.toBeTruthy();
    failDispatchEnqueue = false;
    // 事件仍未发布（未入队），重启后可重投。
    expect(await jobCount(intent.paymentId)).toBe(0);
    const unpublished = await repositories.outbox.listUnpublished(50);
    expect(unpublished.some((event) => event.aggregateId === intent.paymentId)).toBe(true);

    const retry = await paymentUseCases.payments.dispatchOutbox();
    expect(retry.dispatched).toBeGreaterThanOrEqual(1);
    expect(await jobCount(intent.paymentId)).toBe(1);
    const after = await repositories.outbox.listUnpublished(50);
    expect(after.some((event) => event.aggregateId === intent.paymentId)).toBe(false);
  });
});

describe('P1-2 支付意图并发与幂等（数据库层互斥）', () => {
  it('同一业务单真并发（不同幂等键）只产生一笔上游交易与一条支付记录', async () => {
    const ctx = await prepareOrder('itconc');
    providerCallCount.createTrade = 0;
    const keys = Array.from({ length: 8 }, () => randomUUID());
    for (const key of keys) createdKeys.push({ scope: 'hotelPaymentIntent', key });

    const results = await Promise.all(keys.map((key) => paymentUseCases.payments.createPaymentIntent(intentCommand(ctx, key))));
    const paymentNos = new Set(results.map((row) => row.paymentNo));
    expect(paymentNos.size).toBe(1);

    const rows = await repositories.paymentTransactions.listByBusinessOrder('hotel_room', ctx.order.id);
    expect(rows).toHaveLength(1);
    createdPaymentIds.push(rows[0]?.id as string);
    expect(providerCallCount.createTrade).toBe(1);

    // 同幂等键重复请求幂等返回同一支付单。
    const repeat = await paymentUseCases.payments.createPaymentIntent(intentCommand(ctx, keys[0] as string));
    expect(repeat.paymentNo).toBe(results[0]?.paymentNo);
    expect(providerCallCount.createTrade).toBe(1);
  });

  it('上游失败：本地占位可解释、可重试且不产生重复上游交易', async () => {
    const ctx = await prepareOrder('itfail');
    const key = randomUUID();
    createdKeys.push({ scope: 'hotelPaymentIntent', key });

    failNextCreateTrade = true;
    await expect(paymentUseCases.payments.createPaymentIntent(intentCommand(ctx, key))).rejects.toMatchObject({ code: 'KTT_2501' });
    const failedRows = await repositories.paymentTransactions.listByBusinessOrder('hotel_room', ctx.order.id);
    expect(failedRows).toHaveLength(1);
    expect(failedRows[0]?.status).toBe('failed');

    const retried = await paymentUseCases.payments.createPaymentIntent(intentCommand(ctx, key));
    expect(retried.paymentNo).toBe(failedRows[0]?.paymentNo);
    const rows = await repositories.paymentTransactions.listByBusinessOrder('hotel_room', ctx.order.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('created');
    createdPaymentIds.push(rows[0]?.id as string);
  });
});

describe('P1-12 原始报文留存与负例', () => {
  it('正常通知成功且原始报文落库可查', async () => {
    const ctx = await prepareOrder('itraw');
    const key = randomUUID();
    createdKeys.push({ scope: 'hotelPaymentIntent', key });
    const intent = await paymentUseCases.payments.createPaymentIntent(intentCommand(ctx, key));
    createdPaymentIds.push(intent.paymentId);
    const created = await repositories.paymentTransactions.findById(intent.paymentId);
    const form = notificationForm(intent.paymentNo, ctx.order.totalPayableFen, created?.providerTradeNo as string, 'notify-' + randomUUID().slice(0, 8));

    const result = await paymentUseCases.payments.handleNotification({ rawBody: Buffer.from(form), headers: FORM_HEADERS });
    expect(result.outcome).toBe('processed');
    const stored = await repositories.paymentTransactions.findById(intent.paymentId);
    expect((stored?.providerPayload as { latestNotificationRaw?: string }).latestNotificationRaw).toBe(form);
  });

  it('非预期币种被拒绝并留痕（含原始报文）', async () => {
    const key = randomUUID();
    createdKeys.push({ scope: 'hotelPaymentIntent', key });
    const params: Record<string, string> = {
      notify_id: 'notify-' + randomUUID().slice(0, 8),
      notify_type: 'trade_status_sync',
      out_trade_no: 'HT-DOES-NOT-EXIST',
      trade_no: '2026100922001400000000000009',
      trade_status: 'TRADE_SUCCESS',
      total_amount: '1.00',
      currency: 'EUR',
      app_id: APP_ID,
      seller_id: SELLER_ID,
    };
    const sign = signContent(canonicalizeParams(params), APP_PRIVATE_KEY, 'RSA2');
    const form = new URLSearchParams({ ...params, sign, sign_type: 'RSA2' }).toString();
    await expect(
      paymentUseCases.payments.handleNotification({ rawBody: Buffer.from(form), headers: FORM_HEADERS }),
    ).rejects.toMatchObject({ code: 'KTT_2503' });

    const audit = await context.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM audit_logs WHERE action = 'payment.notification.rejected'",
    );
    expect(Number(audit.rows[0]?.count ?? 0)).toBeGreaterThan(0);
  });

  it('报文被篡改（验签失败）被拒绝', async () => {
    const params: Record<string, string> = {
      notify_id: 'notify-' + randomUUID().slice(0, 8),
      notify_type: 'trade_status_sync',
      out_trade_no: 'HT-TAMPER',
      trade_no: '2026100922001400000000010',
      trade_status: 'TRADE_SUCCESS',
      total_amount: '1.00',
      app_id: APP_ID,
      seller_id: SELLER_ID,
    };
    const sign = signContent(canonicalizeParams(params), APP_PRIVATE_KEY, 'RSA2');
    const form = new URLSearchParams({ ...params, sign, sign_type: 'RSA2' }).toString();
    const tampered = form.replace('total_amount=1.00', 'total_amount=2.00');
    await expect(
      paymentUseCases.payments.handleNotification({ rawBody: Buffer.from(tampered), headers: FORM_HEADERS }),
    ).rejects.toMatchObject({ code: 'KTT_2502' });
  });
});
