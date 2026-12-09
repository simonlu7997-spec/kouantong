/**
 * @ktt/api / bootstrap/payment —— 支付用例装配（ARCH_SPEC Task 11 / §4.3 规则 3/5）
 *
 * 支付宝协议只在 @ktt/adapters/src/alipay；本文件按 ALIPAY_PROVIDER 选择 stub/real。
 * 跨域结算（支付成功 -> 住宿订单 paid）通过 BusinessOrderSettlementPort 注入住宿用例。
 */
import { KttError } from '@ktt/contracts';
import type { Env } from '@ktt/config';
import type { Repositories } from '@ktt/db';
import { JobWorker } from '@ktt/jobs';
import {
  HOTEL_ORDER_REFUND_JOB_TYPE,
  PAYMENT_SPLIT_JOB_TYPE,
  PaymentService,
  ReconciliationService,
  createHotelOrderRefundHandler,
  createPaymentSplitHandler,
  systemClock,
  type BusinessOrderSettlementPort,
} from '@ktt/domain-payment';
import { createAlipayProvider, type AlipayProviderMode } from '@ktt/adapters';
import { createPaymentUnitOfWork } from './payment-unit-of-work.ts';
import type { StayUseCases } from './stay.ts';
import type { ShoppingUseCases } from './shopping.ts';
import type { CatalogUseCases } from './catalog.ts';

/** outbox 投递器 job 类型（由后台消费者周期驱动，幂等投递分账任务）。 */
export const OUTBOX_DISPATCH_JOB_TYPE = 'outbox_dispatch';

export interface PaymentUseCases {
  payments: PaymentService;
  reconciliation: ReconciliationService;
  providerMode: AlipayProviderMode;
  platformAccountRef: string;
  worker: JobWorker;
}

export interface BuildPaymentInput {
  env: Env;
  repositories: Repositories;
  stay: StayUseCases;
  shopping?: ShoppingUseCases;
  catalog?: CatalogUseCases;
}

export function buildPaymentUseCases(input: {
  env: Env;
  repositories: Repositories;
  stay?: StayUseCases;
  shopping?: ShoppingUseCases;
  catalog?: CatalogUseCases;
}): PaymentUseCases {
  const { env, repositories } = input;
  const bundle = createAlipayProvider({
    mode: env.ALIPAY_PROVIDER,
    gatewayUrl: env.ALIPAY_GATEWAY_URL,
    appId: env.ALIPAY_APP_ID ?? null,
    sellerId: env.ALIPAY_MERCHANT_ID ?? null,
    privateKey: env.ALIPAY_PRIVATE_KEY ?? null,
    publicKey: env.ALIPAY_PUBLIC_KEY ?? null,
    notifyUrl: env.ALIPAY_NOTIFY_URL ?? null,
    returnUrlBase: env.ALIPAY_RETURN_URL_BASE ?? null,
    sandbox: env.ALIPAY_SANDBOX,
  });

  const stay = input.stay;
  const shopping = input.shopping;
  const settlement: BusinessOrderSettlementPort = {
    async markPaid({ purpose, businessOrderId }) {
      if (purpose === 'hotel_room') {
        if (!stay) throw new KttError('KTT_9000', '住宿结算未装配');
        await stay.orders.markPaid({ orderId: businessOrderId });
        return;
      }
      if (purpose === 'shopping_goods_service') {
        if (!shopping) throw new KttError('KTT_9000', '代搜订单结算未装配');
        await shopping.orders.markPaid({ orderId: businessOrderId });
        return;
      }
      throw new KttError('KTT_9000', '未知支付用途');
    },
    async markRefunded({ purpose, businessOrderId }) {
      if (purpose === 'hotel_room') {
        if (!stay) throw new KttError('KTT_9000', '住宿结算未装配');
        await stay.orders.markRefunded({ orderId: businessOrderId });
        return;
      }
      if (purpose === 'shopping_goods_service') {
        if (!shopping) throw new KttError('KTT_9000', '代搜订单结算未装配');
        await shopping.orders.markRefunded({ orderId: businessOrderId });
        return;
      }
      throw new KttError('KTT_9000', '未知支付用途');
    },
  };

  const platformAccountRef = env.ALIPAY_MERCHANT_ID ?? 'PLATFORM';
  // P1-1：事务边界——支付状态 + 业务订单 + 库存 + outbox + 审计 同一数据库事务。
  const uow = createPaymentUnitOfWork({
    env,
    executor: repositories.executor,
    ...(input.catalog ? { catalog: input.catalog } : {}),
  });
  const payments = new PaymentService({
    transactions: repositories.paymentTransactions,
    splits: repositories.paymentSplits,
    provider: bundle.provider,
    settlement,
    jobs: repositories.jobs,
    audit: repositories.auditLogs,
    outbox: repositories.outbox,
    uow,
    clock: systemClock,
    ids: { next: () => crypto.randomUUID() },
    platformAccountRef,
    notifyUrl: env.ALIPAY_NOTIFY_URL ?? null,
  });

  const reconciliation = new ReconciliationService({
    transactions: repositories.paymentTransactions,
    splits: repositories.paymentSplits,
    provider: bundle.provider,
    clock: systemClock,
  });

  const worker = new JobWorker({
    queue: repositories.jobs,
    workerId: 'ktt-payment-worker',
    handlers: {
      [PAYMENT_SPLIT_JOB_TYPE]: createPaymentSplitHandler(payments),
      // P0-1：住宿订单退款执行（商家拒单 / 运营取消进入 refund_pending 后触发）。
      [HOTEL_ORDER_REFUND_JOB_TYPE]: createHotelOrderRefundHandler({ payments }),
      // outbox 投递器：幂等消费未发布事件，投递分账任务（崩溃后可重放收敛）。
      [OUTBOX_DISPATCH_JOB_TYPE]: async () => {
        await payments.dispatchOutbox();
      },
    },
    clock: systemClock,
  });

  return { payments, reconciliation, providerMode: bundle.mode, platformAccountRef, worker };
}
