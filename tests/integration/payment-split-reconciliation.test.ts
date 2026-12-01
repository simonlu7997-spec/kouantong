/**
 * 集成测试：支付分账与对账（ARCH_SPEC Task 11 / §10.5）
 * 覆盖：支付金额 = 主商家 + 平台 + 履约方（尾差归主商家）；分账执行；对账发现金额/分账差异。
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
  buildSplitPlan,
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
    workerId: 'ktt-payment-split-it',
    handlers: { [PAYMENT_SPLIT_JOB_TYPE]: createPaymentSplitHandler(payments) },
    clock: systemClock,
  });
  return { payments, reconciliation, providerMode: 'stub', platformAccountRef: SELLER_ID, worker };
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-split-recon' });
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
    await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [createdVisitorIds]);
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

async function paidPayment() {
  const merchant = await createMerchant('itsp' + randomUUID().slice(0, 4));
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
  const key = randomUUID();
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
  const payment = await repositories.paymentTransactions.findById(intent.paymentId);
  const form = notificationForm(intent.paymentNo, order.totalPayableFen, payment?.providerTradeNo as string, 'notify-' + randomUUID().slice(0, 8));
  await paymentUseCases.payments.handleNotification({
    rawBody: Buffer.from(form),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  await context.pool.query(
    "UPDATE job_queue SET status = 'succeeded', locked_at = NULL WHERE job_type = 'payment_split' AND dedupe_key = $1",
    [intent.paymentId],
  );
  return { merchant, order, intent, payment };
}

describe('分账金额守恒与对账（真实 PostgreSQL + stub Provider）', () => {
  it('分账计划尾差归主商家，金额之和恒等于支付金额', () => {
    const plan = buildSplitPlan({
      amountFen: 10001,
      commissionRate: 0.1,
      merchantAccountRef: 'M',
      platformAccountRef: 'P',
    });
    const merchant = plan.entries.find((row) => row.recipientType === 'merchant');
    const platform = plan.entries.find((row) => row.recipientType === 'platform');
    expect(platform?.amountFen).toBe(1000);
    expect(merchant?.amountFen).toBe(9001);
    expect(plan.entries.reduce((sum, row) => sum + row.amountFen, 0)).toBe(10001);
  });

  it('支付成功后执行分账并对账一致；篡改金额可被检出', async () => {
    const { order, intent } = await paidPayment();

    await paymentUseCases.payments.executeSplit({ paymentId: intent.paymentId });
    const splits = await repositories.paymentSplits.listByPaymentId(intent.paymentId);
    expect(splits).toHaveLength(2);
    expect(splits.every((row) => row.status === 'succeeded')).toBe(true);
    expect(splits.reduce((sum, row) => sum + row.amountFen, 0)).toBe(order.totalPayableFen);

    const clean = await paymentUseCases.reconciliation.reconcilePayments({
      purpose: 'hotel_room',
      paymentNos: [intent.paymentNo],
    });
    expect(clean.checked).toBe(1);
    expect(clean.mismatched).toBe(0);
    expect(clean.items[0]?.splitsBalanced).toBe(true);

    const before = await repositories.paymentTransactions.findById(intent.paymentId);
    await context.pool.query('UPDATE payment_transactions SET amount_fen = amount_fen + 100 WHERE id = $1', [intent.paymentId]);
    const dirty = await paymentUseCases.reconciliation.reconcilePayments({
      purpose: 'hotel_room',
      paymentNos: [intent.paymentNo],
    });
    expect(dirty.mismatched).toBe(1);
    const discrepancies = dirty.items[0]?.discrepancies ?? [];
    expect(discrepancies).toContain('amount_mismatch');
    expect(discrepancies).toContain('split_amount_mismatch');

    await context.pool.query('UPDATE payment_transactions SET amount_fen = $2 WHERE id = $1', [intent.paymentId, before?.amountFen]);
  });

  it('分账任务重复执行不重复建账（幂等）', async () => {
    const { intent } = await paidPayment();
    await paymentUseCases.payments.executeSplit({ paymentId: intent.paymentId });
    const first = await repositories.paymentSplits.listByPaymentId(intent.paymentId);
    const again = await paymentUseCases.payments.executeSplit({ paymentId: intent.paymentId });
    expect(again.created).toBe(0);
    expect(again.succeeded).toBe(0);
    const second = await repositories.paymentSplits.listByPaymentId(intent.paymentId);
    expect(second).toHaveLength(first.length);
    expect(second.every((row) => row.status === 'succeeded')).toBe(true);
  });
});
