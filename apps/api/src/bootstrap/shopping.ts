/**
 * @ktt/api / bootstrap/shopping —— 购物代搜用例装配（ARCH_SPEC Task 16 / §4.3 规则 3/5）。
 * 与商品检索（Task 15）通过 CatalogSearchPort 对接；订单支付结算由 bootstrap/payment 反向注入。
 */
import type { Env } from '@ktt/config';
import { createRepositories, runInUnitOfWork, type Repositories } from '@ktt/db';
import {
  DEFAULT_PLATFORM_SHARE,
  DEFAULT_QUOTE_TTL_MINUTES,
  DEFAULT_REUSE_WINDOW_MS,
  DispatchService,
  ShoppingOrderService,
  ShoppingQuoteService,
  ShoppingRequestService,
  systemClock,
  type CatalogSearchPort,
  type MerchantDirectoryPort,
} from '@ktt/domain-shopping';
import type { CatalogUseCases } from './catalog.ts';

export interface ShoppingUseCases {
  requests: ShoppingRequestService;
  quotes: ShoppingQuoteService;
  orders: ShoppingOrderService;
  dispatch: DispatchService;
  /** 可接代搜派单的商家目录（用户端选择派单对象）。 */
  fulfillers: MerchantDirectoryPort;
}

export interface BuildShoppingInput {
  env: Env;
  repositories: Repositories;
  catalog: CatalogUseCases;
  /** 检索实现覆盖（测试注入 stub；缺省用 Task 15 的 CatalogSearchService）。 */
  searchService?: CatalogSearchPort;
  /** 报价参数覆盖（测试用）。 */
  serviceFeeRate?: number;
  estimatedShippingFen?: number;
  quoteTtlMinutes?: number;
  reuseWindowMs?: number;
  platformShare?: number;
}

export function buildShoppingUseCases(input: BuildShoppingInput): ShoppingUseCases {
  const { repositories, catalog } = input;
  const ids = { next: () => crypto.randomUUID() };
  const clock = systemClock;

  const merchants: MerchantDirectoryPort = {
    findById: (id) => repositories.merchants.findById(id),
    listActiveFulfillers: (limit) => repositories.merchants.listActiveFulfillers(limit),
  };

  const requests = new ShoppingRequestService({
    requests: repositories.shoppingRequests,
    // P2-15：代搜需求写入前校验 conversationId 归属。
    conversations: repositories.conversations,
    clock,
    ids,
    audit: repositories.auditLogs,
  });

  const catalogSearch =
    input.searchService ?? (catalog.createSearchService({ platform: '1688' }) as CatalogSearchPort);

  const quotes = new ShoppingQuoteService({
    requests: repositories.shoppingRequests,
    quotes: repositories.shoppingQuotes,
    catalog: catalogSearch,
    clock,
    ids,
    audit: repositories.auditLogs,
    ...(input.serviceFeeRate !== undefined ? { serviceFeeRate: input.serviceFeeRate } : {}),
    ...(input.estimatedShippingFen !== undefined ? { estimatedShippingFen: input.estimatedShippingFen } : {}),
    ...(input.quoteTtlMinutes !== undefined ? { quoteTtlMinutes: input.quoteTtlMinutes } : {}),
    ...(input.reuseWindowMs !== undefined ? { reuseWindowMs: input.reuseWindowMs } : {}),
    // P2-5：报价刷新（清旧 + 写新 + 状态迁移）走同一事务。
    uow: {
      run: (fn) =>
        runInUnitOfWork(
          repositories.executor,
          (tx) => {
            const scoped = createRepositories(tx);
            return { quotes: scoped.shoppingQuotes, requests: scoped.shoppingRequests };
          },
          (scope) => fn(scope),
        ),
    },
  });

  const orders = new ShoppingOrderService({
    requests: repositories.shoppingRequests,
    quotes: repositories.shoppingQuotes,
    orders: repositories.shoppingOrders,
    dispatch: repositories.dispatchTasks,
    merchants,
    clock,
    ids,
    audit: repositories.auditLogs,
    ...(input.platformShare !== undefined ? { platformShare: input.platformShare } : {}),
    // P2-1：选中报价后的建单/标记报价/派单/需求状态/审计走同一事务。
    uow: {
      run: (fn) =>
        runInUnitOfWork(
          repositories.executor,
          (tx) => {
            const scoped = createRepositories(tx);
            return {
              orders: scoped.shoppingOrders,
              quotes: scoped.shoppingQuotes,
              dispatch: scoped.dispatchTasks,
              requests: scoped.shoppingRequests,
              audit: scoped.auditLogs,
            };
          },
          (scope) => fn(scope),
        ),
    },
  });

  const dispatch = new DispatchService({
    dispatch: repositories.dispatchTasks,
    orders: repositories.shoppingOrders,
    merchants,
    clock,
    audit: repositories.auditLogs,
    // 派单 = 任务状态 + 订单归属（fulfillerMerchantId / paymentMode）一起落库，
    // 只写一边会出现「商家看到派单却打不开订单」的不一致。
    uow: {
      run: (fn) =>
        runInUnitOfWork(
          repositories.executor,
          (tx) => {
            const scoped = createRepositories(tx);
            return { dispatch: scoped.dispatchTasks, orders: scoped.shoppingOrders };
          },
          (scope) => fn(scope),
        ),
    },
  });

  return { requests, quotes, orders, dispatch, fulfillers: merchants };
}

export const shoppingDefaults = {
  platformShare: DEFAULT_PLATFORM_SHARE,
  quoteTtlMinutes: DEFAULT_QUOTE_TTL_MINUTES,
  reuseWindowMs: DEFAULT_REUSE_WINDOW_MS,
};
