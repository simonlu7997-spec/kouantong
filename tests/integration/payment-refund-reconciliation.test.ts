/**
 * 集成测试：退款与退款对账（ARCH_SPEC Task 11 / §10.5）
 * 覆盖：主动退款（服务调用）、退款异步通知、分账逆向、退款对账差异检出。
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
  HOTEL_ORDER_REFUND_JOB_TYPE,
  PAYMENT_SPLIT_JOB_TYPE,
  PaymentService,
  ReconciliationService,
  createHotelOrderRefundHandler,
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
    workerId: 'ktt-payment-refund-it',
    handlers: {
      [PAYMENT_SPLIT_JOB_TYPE]: createPaymentSplitHandler(payments),
      // P0-1：商家拒单/运营取消后由该作业真正调用渠道退款。
      [HOTEL_ORDER_REFUND_JOB_TYPE]: createHotelOrderRefundHandler({ payments }),
    },
    clock: systemClock,
  });
  return { payments, reconciliation, providerMode: 'stub', platformAccountRef: SELLER_ID, worker };
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-refund-recon' });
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
    // P0-1：退款作业的 dedupeKey 形如 hotel-refund:<orderId>。
    await context.pool.query('DELETE FROM job_queue WHERE dedupe_key = ANY($1::text[])', [
      createdOrderIds.map((id) => 'hotel-refund:' + id),
    ]);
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

async function stockInventory(merchantId: string, roomTypeId: string): Promise<string[]> {
  const base = Date.now();
  const dates = [1, 2].map((index) => new Date(base + index * 86400000).toISOString().slice(0, 10));
  await stayUseCases.inventory.updateBatch({
    merchantId,
    staffUserId: null,
    roomTypeId,
    dates: dates.map((date) => ({ date, totalRooms: 2, availableRooms: 2, priceFen: 22800 })),
  });
  return dates;
}

async function newVisitorId(): Promise<string> {
  const visitor = await repositories.visitors.create({ locale: 'zh-CN' });
  createdVisitorIds.push(visitor.id);
  return visitor.id;
}

function paymentForm(paymentNo: string, amountFen: number, tradeNo: string, notifyId: string): string {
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

function refundForm(paymentNo: string, totalFen: number, refundFen: number, tradeNo: string, outRefundNo: string): string {
  const params: Record<string, string> = {
    notify_id: 'notify-' + randomUUID().slice(0, 8),
    notify_type: 'refund',
    out_trade_no: paymentNo,
    trade_no: tradeNo,
    trade_status: 'TRADE_SUCCESS',
    refund_status: 'REFUND_SUCCESS',
    out_refund_no: outRefundNo,
    refund_fee: fenToYuan(refundFen),
    total_amount: fenToYuan(totalFen),
    app_id: APP_ID,
    seller_id: SELLER_ID,
    charset: 'utf-8',
  };
  const sign = signContent(canonicalizeParams(params), APP_PRIVATE_KEY, 'RSA2');
  return new URLSearchParams({ ...params, sign, sign_type: 'RSA2' }).toString();
}

async function paidPaymentWithSplits() {
  const merchant = await createMerchant('itrf' + randomUUID().slice(0, 4));
  const roomType = await createRoomType(merchant.id);
  const dates = await stockInventory(merchant.id, roomType.id);
  const visitorId = await newVisitorId();
  const order = await stayUseCases.orders.createOrder({
    visitorId,
    roomTypeId: roomType.id,
    checkIn: dates[0] as string,
    checkOut: dates[1] as string,
    guestCount: 2,
    roomCount: 1,
  });
  createdOrderIds.push(order.id);
  const intent = await paymentUseCases.payments.createPaymentIntent({
    purpose: 'hotel_room',
    businessOrderId: order.id,
    payerVisitorId: visitorId,
    payeeMerchantId: merchant.id,
    payeeAccountRef: merchant.id,
    amountFen: order.totalPayableFen,
    subject: '住宿订单 ' + order.orderNo,
    returnPath: '/return',
    idempotencyKey: randomUUID(),
    commissionFen: order.commissionFen,
  });
  createdPaymentIds.push(intent.paymentId);
  const payment = await repositories.paymentTransactions.findById(intent.paymentId);
  await paymentUseCases.payments.handleNotification({
    rawBody: Buffer.from(paymentForm(intent.paymentNo, order.totalPayableFen, payment?.providerTradeNo as string, 'notify-' + randomUUID().slice(0, 8))),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  await context.pool.query(
    "UPDATE job_queue SET status = 'succeeded', locked_at = NULL WHERE job_type = 'payment_split' AND dedupe_key = $1",
    [intent.paymentId],
  );
  await paymentUseCases.payments.executeSplit({ paymentId: intent.paymentId });
  const afterPay = await repositories.paymentTransactions.findById(intent.paymentId);
  return { merchant, order, intent, payment: afterPay };
}

async function moveToRefundPending(merchantId: string, orderId: string) {
  return stayUseCases.orders.merchantConfirm({ merchantId, orderId, accepted: false, reason: '客人取消', ...ACTOR });
}

describe('退款与退款对账（真实 PostgreSQL + stub Provider）', () => {
  it('P0-1 端到端：商家拒单 → 退款作业入队并被消费 → 支付单与订单均转 refunded', async () => {
    const { merchant, order, intent } = await paidPaymentWithSplits();

    await moveToRefundPending(merchant.id, order.id);
    const pendingOrder = await stayUseCases.orders.getOrderForVisitor({ visitorId: order.visitorId, orderId: order.id });
    expect(pendingOrder.status).toBe('refund_pending');

    // 关键断言：订单进入退款中时必须真的产生退款作业（修复前这里恒为空）。
    const queued = await context.pool.query<{ id: string }>(
      "SELECT id FROM job_queue WHERE job_type = 'hotel_order_refund' AND dedupe_key = $1",
      ['hotel-refund:' + order.id],
    );
    expect(queued.rows).toHaveLength(1);

    // 由真实队列消费者领取并执行（不是直接调 service）。
    // 用只注册退款作业的专用 worker：避免被库里其他类型的历史任务抢占批量额度。
    const refundWorker = new JobWorker({
      queue: repositories.jobs,
      workerId: 'ktt-refund-e2e',
      handlers: { [HOTEL_ORDER_REFUND_JOB_TYPE]: createHotelOrderRefundHandler({ payments: paymentUseCases.payments }) },
      clock: systemClock,
    });
    const summary = await refundWorker.runOnce(50);
    expect(summary.failed).toBe(0);
    expect(summary.succeeded).toBeGreaterThanOrEqual(1);

    const stored = await repositories.paymentTransactions.findById(intent.paymentId);
    expect(stored?.status).toBe('refunded');
    const splits = await repositories.paymentSplits.listByPaymentId(intent.paymentId);
    expect(splits.every((row) => row.status === 'reversed')).toBe(true);

    const refundedOrder = await stayUseCases.orders.getOrderForVisitor({ visitorId: order.visitorId, orderId: order.id });
    expect(refundedOrder.status).toBe('refunded');

    const job = await context.pool.query<{ status: string }>('SELECT status FROM job_queue WHERE id = $1', [
      queued.rows[0]!.id,
    ]);
    expect(job.rows[0]?.status).toBe('succeeded');

    // 幂等：再次触发拒单（已退款）不应产生第二笔退款作业执行失败。
    await moveToRefundPending(merchant.id, order.id);
    const again = await refundWorker.runOnce(50);
    expect(again.failed).toBe(0);
    const storedAgain = await repositories.paymentTransactions.findById(intent.paymentId);
    expect(storedAgain?.status).toBe('refunded');
  });

  it('主动退款：支付单转 refunded、分账逆向、住宿订单转 refunded，退款对账一致', async () => {
    const { merchant, order, intent } = await paidPaymentWithSplits();
    await moveToRefundPending(merchant.id, order.id);

    const outcome = await paymentUseCases.payments.refund({ paymentNo: intent.paymentNo, reason: '客人取消' });
    expect(outcome.status).toBe('succeeded');
    expect(outcome.refundAmountFen).toBe(order.totalPayableFen);

    const stored = await repositories.paymentTransactions.findById(intent.paymentId);
    expect(stored?.status).toBe('refunded');
    const splits = await repositories.paymentSplits.listByPaymentId(intent.paymentId);
    expect(splits.every((row) => row.status === 'reversed')).toBe(true);

    const refundedOrder = await stayUseCases.orders.getOrderForVisitor({ visitorId: order.visitorId, orderId: order.id });
    expect(refundedOrder.status).toBe('refunded');

    const report = await paymentUseCases.reconciliation.reconcileRefunds({
      purpose: 'hotel_room',
      paymentNos: [intent.paymentNo],
    });
    expect(report.checked).toBe(1);
    expect(report.mismatched).toBe(0);

    const repeat = await paymentUseCases.payments.refund({ paymentNo: intent.paymentNo });
    expect(repeat.status).toBe('already_refunded');
  });

  it('退款异步通知：验签通过后支付单与订单转 refunded', async () => {
    const { merchant, order, intent, payment } = await paidPaymentWithSplits();
    await moveToRefundPending(merchant.id, order.id);

    const outRefundNo = 'RF-' + intent.paymentNo;
    const body = refundForm(intent.paymentNo, order.totalPayableFen, order.totalPayableFen, payment?.providerTradeNo as string, outRefundNo);
    const result = await paymentUseCases.payments.handleNotification({
      rawBody: Buffer.from(body),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(result.outcome).toBe('refunded');

    const stored = await repositories.paymentTransactions.findById(intent.paymentId);
    expect(stored?.status).toBe('refunded');
    const splits = await repositories.paymentSplits.listByPaymentId(intent.paymentId);
    expect(splits.every((row) => row.status === 'reversed')).toBe(true);
    const refundedOrder = await stayUseCases.orders.getOrderForVisitor({ visitorId: order.visitorId, orderId: order.id });
    expect(refundedOrder.status).toBe('refunded');

    const duplicate = await paymentUseCases.payments.handleNotification({
      rawBody: Buffer.from(body),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(duplicate.outcome).toBe('duplicate');
  });

  it('对账可检出数据库与支付宝侧状态不一致', async () => {
    const { intent } = await paidPaymentWithSplits();
    await context.pool.query("UPDATE payment_transactions SET status = 'refunded' WHERE id = $1", [intent.paymentId]);
    const report = await paymentUseCases.reconciliation.reconcileRefunds({
      purpose: 'hotel_room',
      paymentNos: [intent.paymentNo],
    });
    expect(report.mismatched).toBe(1);
    const discrepancies = report.items[0]?.discrepancies ?? [];
    expect(discrepancies).toContain('refund_status_mismatch');
    expect(discrepancies).toContain('split_not_reversed');
  });
});
