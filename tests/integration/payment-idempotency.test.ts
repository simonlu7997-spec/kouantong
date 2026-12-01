/**
 * 集成测试：支付幂等与回调去重（ARCH_SPEC Task 11 / §10.5）
 * - 同一支付宝通知并发 20 次只产生一次状态迁移与一个分账任务；
 * - 同幂等键重复创建支付单复用同一支付单；
 * - 支付成功后住宿订单转 paid，分账金额之和 = 支付金额。
 */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildMerchantUseCases, type MerchantUseCases } from '../../apps/api/src/bootstrap/merchant.ts';
import { buildStayUseCases, type StayUseCases } from '../../apps/api/src/bootstrap/stay.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';
import { createPaymentUnitOfWork } from '../../apps/api/src/bootstrap/payment-unit-of-work.ts';
import { JobWorker } from '../../packages/jobs/src/index.ts';
import {
  PAYMENT_SPLIT_JOB_TYPE,
  PaymentService,
  ReconciliationService,
  createPaymentSplitHandler,
  systemClock,
  type BusinessOrderSettlementPort,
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
  const settlement: BusinessOrderSettlementPort = {
    async markPaid({ purpose, businessOrderId }) {
      if (purpose === 'hotel_room') await stayUseCases.orders.markPaid({ orderId: businessOrderId });
    },
    async markRefunded({ purpose, businessOrderId }) {
      if (purpose === 'hotel_room') await stayUseCases.orders.markRefunded({ orderId: businessOrderId });
    },
  };
  const payments = new PaymentService({
    transactions: repositories.paymentTransactions,
    splits: repositories.paymentSplits,
    provider: bundle.provider,
    settlement,
    jobs: repositories.jobs,
    audit: repositories.auditLogs,
    outbox: repositories.outbox,
    uow: createPaymentUnitOfWork({ env, executor: repositories.executor }),
    clock: systemClock,
    ids: { next: () => randomUUID() },
    platformAccountRef: SELLER_ID,
    notifyUrl: null,
  });
  const reconciliation = new ReconciliationService({
    transactions: repositories.paymentTransactions,
    splits: repositories.paymentSplits,
    provider: bundle.provider,
    clock: systemClock,
  });
  const worker = new JobWorker({
    queue: repositories.jobs,
    workerId: 'ktt-payment-it',
    handlers: { [PAYMENT_SPLIT_JOB_TYPE]: createPaymentSplitHandler(payments) },
    clock: systemClock,
  });
  return { payments, reconciliation, providerMode: 'stub', platformAccountRef: SELLER_ID, worker };
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-payment-idempotency' });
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
    await context.pool.query('DELETE FROM user_identities WHERE visitor_id = ANY($1::uuid[])', [createdVisitorIds]);
    await context.pool.query('DELETE FROM user_profiles WHERE visitor_id = ANY($1::uuid[])', [createdVisitorIds]);
    await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [createdVisitorIds]);
  }
  if (createdKeys.length > 0) {
    for (const row of createdKeys) {
      await context.pool.query('DELETE FROM idempotency_keys WHERE scope = $1 AND idempotency_key = $2', [row.scope, row.key]);
    }
  }
  await context.close();
});

const ACTOR = { actorId: randomUUID(), requestId: null, ipHash: null };

async function createMerchant(prefix: string) {
  const result = await merchantUseCases.merchantService.createMerchant({
    ...ACTOR,
    data: {
      category: 'hotel',
      legalName: prefix + '宾馆有限公司',
      displayName: prefix + '宾馆',
      addressText: '霍尔果斯市友谊路 1 号',
      translations: [{ locale: 'zh-CN', displayName: prefix + '宾馆', summary: '', addressText: 'a', notices: null }],
    },
  });
  createdMerchantIds.push(result.merchant.id);
  // 在线支付要求履约方已开通收款账户；缺省为空时 payment-intents 返回 KTT_1000（HTTP 400）。
  await context.pool.query('UPDATE merchants SET alipay_account_ref = $1 WHERE id = $2', [
    '2088' + prefix,
    result.merchant.id,
  ]);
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

async function stockInventory(merchantId: string, roomTypeId: string, days: number, rooms: number): Promise<string[]> {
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

function notificationForm(paymentNo: string, amountFen: number, notifyId: string, extra: Record<string, string> = {}): string {
  const params: Record<string, string> = {
    notify_id: notifyId,
    notify_type: 'trade_status_sync',
    out_trade_no: paymentNo,
    trade_no: '2026' + String(Date.now()).slice(-10) + '0001',
    trade_status: 'TRADE_SUCCESS',
    total_amount: fenToYuan(amountFen),
    app_id: APP_ID,
    seller_id: SELLER_ID,
    charset: 'utf-8',
    ...extra,
  };
  const sign = signContent(canonicalizeParams(params), APP_PRIVATE_KEY, 'RSA2');
  return new URLSearchParams({ ...params, sign, sign_type: 'RSA2' }).toString();
}

describe('支付幂等与回调去重（真实 PostgreSQL + stub Provider）', () => {
  it('同一通知并发 20 次：只迁移一次、只入队一个分账任务', async () => {
    const merchant = await createMerchant('itpay' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id);
    const dates = await stockInventory(merchant.id, roomType.id, 2, 2);
    const visitorId = await newVisitorId();
    const order = await createOrder(merchant.id, roomType.id, dates[0] as string, dates[1] as string, visitorId);

    const key = randomUUID();
    createdKeys.push({ scope: 'hotelPaymentIntent', key });
    const intent = await paymentUseCases.payments.createPaymentIntent({
      purpose: 'hotel_room',
      businessOrderId: order.id,
      payerVisitorId: visitorId,
      payeeMerchantId: merchant.id,
      payeeAccountRef: merchant.id,
      amountFen: order.totalPayableFen,
      subject: '住宿订单 ' + order.orderNo,
      returnPath: '/return',
      idempotencyKey: key,
      commissionFen: order.commissionFen,
    });
    createdPaymentIds.push(intent.paymentId);
    expect(intent.status).toBe('created');

    const createdPayment = await repositories.paymentTransactions.findById(intent.paymentId);
    expect(createdPayment?.providerTradeNo).toBeTruthy();
    const notifyId = 'notify-' + randomUUID().slice(0, 8);
    const form = notificationForm(intent.paymentNo, order.totalPayableFen, notifyId, {
      trade_no: createdPayment?.providerTradeNo as string,
    });
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        paymentUseCases.payments.handleNotification({
          rawBody: Buffer.from(form),
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        }),
      ),
    );
    expect(results.filter((row) => row.outcome === 'processed')).toHaveLength(1);
    expect(results.filter((row) => row.outcome === 'duplicate')).toHaveLength(19);

    const stored = await repositories.paymentTransactions.findById(intent.paymentId);
    expect(stored?.status).toBe('succeeded');
    expect(stored?.providerTradeNo).toBeTruthy();
    expect(stored?.paidAt).toBeTruthy();

    // P1-1：分账投递经 outbox 派发（与支付状态同事务），此处运行投递器。
    const dispatch = await paymentUseCases.payments.dispatchOutbox();
    expect(dispatch.dispatched).toBe(1);

    const jobs = await context.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM job_queue WHERE job_type = 'payment_split' AND dedupe_key = $1",
      [intent.paymentId],
    );
    expect(jobs.rows[0]?.count).toBe('1');

    const paidOrder = await stayUseCases.orders.getOrderForVisitor({ visitorId, orderId: order.id });
    expect(paidOrder.status).toBe('paid');

    const handler = createPaymentSplitHandler(paymentUseCases.payments);
    await handler(
      { paymentId: intent.paymentId },
      { id: 'it-split', jobType: PAYMENT_SPLIT_JOB_TYPE, payload: { paymentId: intent.paymentId }, attempts: 0, maxAttempts: 1 },
    );
    await context.pool.query(
      "UPDATE job_queue SET status = 'succeeded', locked_at = NULL WHERE job_type = 'payment_split' AND dedupe_key = $1",
      [intent.paymentId],
    );

    const splits = await repositories.paymentSplits.listByPaymentId(intent.paymentId);
    expect(splits).toHaveLength(2);
    const total = splits.reduce((sum, row) => sum + row.amountFen, 0);
    expect(total).toBe(order.totalPayableFen);
    const platform = splits.find((row) => row.recipientType === 'platform');
    const merchantSplit = splits.find((row) => row.recipientType === 'merchant');
    expect(platform?.amountFen).toBe(order.commissionFen);
    expect(merchantSplit?.amountFen).toBe(order.totalPayableFen - order.commissionFen);
    expect(splits.every((row) => row.status === 'succeeded')).toBe(true);

    const report = await paymentUseCases.reconciliation.reconcilePayments({
      purpose: 'hotel_room',
      paymentNos: [intent.paymentNo],
    });
    expect(report.checked).toBe(1);
    expect(report.mismatched).toBe(0);
  });

  it('同幂等键重复创建支付单复用同一支付单', async () => {
    const merchant = await createMerchant('itpay' + randomUUID().slice(0, 4));
    const roomType = await createRoomType(merchant.id);
    const dates = await stockInventory(merchant.id, roomType.id, 2, 2);
    const visitorId = await newVisitorId();
    const order = await createOrder(merchant.id, roomType.id, dates[0] as string, dates[1] as string, visitorId);

    const key = randomUUID();
    createdKeys.push({ scope: 'hotelPaymentIntent', key });
    const command = {
      purpose: 'hotel_room' as const,
      businessOrderId: order.id,
      payerVisitorId: visitorId,
      payeeMerchantId: merchant.id,
      payeeAccountRef: merchant.id,
      amountFen: order.totalPayableFen,
      subject: '住宿订单 ' + order.orderNo,
      returnPath: '/return',
      idempotencyKey: key,
      commissionFen: order.commissionFen,
    };
    const first = await paymentUseCases.payments.createPaymentIntent(command);
    createdPaymentIds.push(first.paymentId);
    const second = await paymentUseCases.payments.createPaymentIntent(command);
    expect(second.paymentId).toBe(first.paymentId);
    expect(second.paymentNo).toBe(first.paymentNo);

    await expect(
      paymentUseCases.payments.createPaymentIntent({ ...command, amountFen: command.amountFen + 1 }),
    ).rejects.toMatchObject({ code: 'KTT_1004' });
  });

  it('HTTP：payment-intents 幂等，webhook 并发 20 次返回 success 且只迁移一次', async () => {
    const httpContext = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-payment-http' });
    const httpRepositories = createRepositories(httpContext.db);
    const httpMerchant = buildMerchantUseCases({ env, repositories: httpRepositories });
    const httpStay = buildStayUseCases({ env, repositories: httpRepositories });
    const identity = buildIdentityUseCases({ env, repositories: httpRepositories });
    const previousStay = stayUseCases;
    stayUseCases = httpStay;
    const httpPayment = buildPayment();
    const app = await buildServer({
      env,
      context: httpContext,
      identity,
      merchant: httpMerchant,
      stay: httpStay,
      payment: httpPayment,
      idempotency: httpRepositories.idempotency,
    });
    await app.ready();
    try {
      const merchant = await createMerchant('itpay' + randomUUID().slice(0, 4));
      const roomType = await createRoomType(merchant.id);
      const dates = await stockInventory(merchant.id, roomType.id, 2, 2);

      const session = await app.inject({ method: 'POST', url: '/api/v1/sessions/anonymous', payload: { locale: 'ru-RU', channel: 'h5' } });
      const cookie = String(session.headers['set-cookie']).split(';')[0] ?? '';
      const visitorId = session.json().data.visitorId as string;
      createdVisitorIds.push(visitorId);

      const orderKey = randomUUID();
      createdKeys.push({ scope: 'createHotelOrder', key: orderKey });
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/hotel-orders',
        headers: { cookie, 'idempotency-key': orderKey },
        payload: { roomTypeId: roomType.id, checkIn: dates[0], checkOut: dates[1], guestCount: 2, roomCount: 1 },
      });
      expect(created.statusCode).toBe(200);
      const orderId = created.json().data.order.orderId as string;
      createdOrderIds.push(orderId);
      const order = await httpStay.orders.getOrderForVisitor({ visitorId, orderId });

      const payKey = randomUUID();
      createdKeys.push({ scope: 'hotelPaymentIntent', key: payKey });
      const intentResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/hotel-orders/' + orderId + '/payment-intents',
        headers: { cookie, 'idempotency-key': payKey },
        payload: { returnPath: '/orders/' + orderId },
      });
      expect(intentResponse.statusCode).toBe(200);
      const paymentNo = intentResponse.json().data.paymentNo as string;
      const replay = await app.inject({
        method: 'POST',
        url: '/api/v1/hotel-orders/' + orderId + '/payment-intents',
        headers: { cookie, 'idempotency-key': payKey },
        payload: { returnPath: '/orders/' + orderId },
      });
      expect(replay.json().data.paymentNo).toBe(paymentNo);
      const payment = await httpRepositories.paymentTransactions.findByPaymentNo(paymentNo);
      expect(payment).toBeTruthy();
      createdPaymentIds.push(payment?.id as string);

      const notifyId = 'notify-' + randomUUID().slice(0, 8);
      const form = notificationForm(paymentNo, order.totalPayableFen, notifyId, {
        trade_no: payment?.providerTradeNo as string,
      });
      const responses = await Promise.all(
        Array.from({ length: 20 }, () =>
          app.inject({
            method: 'POST',
            url: '/webhooks/alipay/payment',
            headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
            payload: form,
          }),
        ),
      );
      for (const response of responses) {
        expect(response.statusCode).toBe(200);
        expect(response.body).toBe('success');
      }

      const stored = await httpRepositories.paymentTransactions.findById(payment?.id as string);
      expect(stored?.status).toBe('succeeded');

      await httpPayment.payments.dispatchOutbox();

      const jobs = await httpContext.pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM job_queue WHERE job_type = 'payment_split' AND dedupe_key = $1",
        [payment?.id],
      );
      expect(jobs.rows[0]?.count).toBe('1');

      await httpContext.pool.query(
        "UPDATE job_queue SET status = 'succeeded', locked_at = NULL WHERE job_type = 'payment_split' AND dedupe_key = $1",
        [payment?.id],
      );

      // P1-12：JSON 通知经路由必须按“原始字节”验签并留存原文（禁止重建 JSON）。
      const merchant2 = await createMerchant('itjson' + randomUUID().slice(0, 4));
      const roomType2 = await createRoomType(merchant2.id);
      const dates2 = await stockInventory(merchant2.id, roomType2.id, 2, 2);
      const order2 = await createOrder(merchant2.id, roomType2.id, dates2[0] as string, dates2[1] as string, visitorId);
      const payKey2 = randomUUID();
      createdKeys.push({ scope: 'hotelPaymentIntent', key: payKey2 });
      const intent2 = await httpPayment.payments.createPaymentIntent({
        purpose: 'hotel_room',
        businessOrderId: order2.id,
        payerVisitorId: visitorId,
        payeeMerchantId: merchant2.id,
        payeeAccountRef: merchant2.id,
        amountFen: order2.totalPayableFen,
        subject: '住宿订单 ' + order2.orderNo,
        returnPath: '/return',
        idempotencyKey: payKey2,
        commissionFen: order2.commissionFen,
      });
      createdPaymentIds.push(intent2.paymentId);
      const payment2 = await httpRepositories.paymentTransactions.findById(intent2.paymentId);
      const jsonParams: Record<string, string> = {
        notify_id: 'notify-' + randomUUID().slice(0, 8),
        notify_type: 'trade_status_sync',
        out_trade_no: intent2.paymentNo,
        trade_no: payment2?.providerTradeNo as string,
        trade_status: 'TRADE_SUCCESS',
        total_amount: fenToYuan(order2.totalPayableFen),
        app_id: APP_ID,
        seller_id: SELLER_ID,
        charset: 'utf-8',
      };
      const rawJson = JSON.stringify({
        ...jsonParams,
        sign: signContent(canonicalizeParams(jsonParams), APP_PRIVATE_KEY, 'RSA2'),
        sign_type: 'RSA2',
      });
      const jsonResponse = await app.inject({
        method: 'POST',
        url: '/webhooks/alipay/payment',
        headers: { 'content-type': 'application/json' },
        payload: rawJson,
      });
      expect(jsonResponse.statusCode).toBe(200);
      expect(jsonResponse.body).toBe('success');
      const storedJson = await httpRepositories.paymentTransactions.findById(intent2.paymentId);
      expect(storedJson?.status).toBe('succeeded');
      expect((storedJson?.providerPayload as { latestNotificationRaw?: string }).latestNotificationRaw).toBe(rawJson);

      const detail = await app.inject({ method: 'GET', url: '/api/v1/hotel-orders/' + orderId, headers: { cookie } });
      expect(detail.statusCode).toBe(200);
      expect(detail.json().data.payment.status).toBe('succeeded');
      expect(detail.json().data.payment.amountFen).toBe(order.totalPayableFen);
    } finally {
      stayUseCases = previousStay;
      await app.close();
    }
  });
});
