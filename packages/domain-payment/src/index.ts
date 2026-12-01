/**
 * @ktt/domain-payment —— 支付单、支付宝适配器边界、回调验签、分账、退款与对账
 * （ARCH_SPEC §4.1 #12 / Task 11）
 */
export const moduleName = '@ktt/domain-payment' as const;
export const moduleDescription = '支付单、支付宝适配器、回调验签、分账、退款、对账' as const;

export type ModuleName = typeof moduleName;

export * from './ports/index.ts';
export * from './domain/payment-status.ts';
export * from './domain/money.ts';
export * from './domain/payment-no.ts';
export * from './application/payment-service.ts';
export * from './application/reconciliation.ts';
export * from './jobs/payment-split.ts';
export * from './jobs/hotel-order-refund.ts';
