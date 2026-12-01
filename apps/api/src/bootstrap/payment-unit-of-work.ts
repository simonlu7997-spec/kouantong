/**
 * @ktt/api / bootstrap/payment-unit-of-work —— 支付域事务边界装配（P1-1）
 *
 * 把“支付状态 + 业务订单（住宿/代搜）+ 库存 + outbox 待投递事件 + 审计”放进同一个 Kysely 事务：
 *   runInUnitOfWork 打开（或复用）事务 → 用事务执行器重建一整套仓储与领域服务 → scope 内端口全部事务化。
 * 领域服务只依赖 @ktt/domain-payment 的 PaymentUnitOfWorkPort，不感知 Kysely（ARCH_SPEC §4.3 规则 3/4/7）。
 */
import { KttError } from '@ktt/contracts';
import type { Env } from '@ktt/config';
import { createRepositories, runInUnitOfWork, type DbExecutor } from '@ktt/db';
import type {
  BusinessOrderSettlementPort,
  PaymentTransactionScope,
  PaymentUnitOfWorkPort,
} from '@ktt/domain-payment';
import { buildStayUseCases } from './stay.ts';
import { buildShoppingUseCases } from './shopping.ts';
import type { CatalogUseCases } from './catalog.ts';

export interface PaymentUnitOfWorkInput {
  env: Env;
  /** 根连接或既有事务；测试可直接传 context.db。 */
  executor: DbExecutor;
  catalog?: CatalogUseCases;
}

export function createPaymentUnitOfWork(input: PaymentUnitOfWorkInput): PaymentUnitOfWorkPort {
  const { env, executor, catalog } = input;
  return {
    run<T>(fn: (scope: PaymentTransactionScope) => Promise<T>): Promise<T> {
      return runInUnitOfWork<PaymentTransactionScope, T>(
        executor,
        (tx) => {
          const repositories = createRepositories(tx);
          const stay = buildStayUseCases({ env, repositories });
          const shopping = catalog ? buildShoppingUseCases({ env, repositories, catalog }) : undefined;
          const settlement: BusinessOrderSettlementPort = {
            async markPaid({ purpose, businessOrderId }) {
              if (purpose === 'hotel_room') {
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
          return {
            transactions: repositories.paymentTransactions,
            splits: repositories.paymentSplits,
            jobs: repositories.jobs,
            audit: repositories.auditLogs,
            outbox: repositories.outbox,
            settlement,
          };
        },
        fn,
      );
    },
  };
}
