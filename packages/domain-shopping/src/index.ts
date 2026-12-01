/**
 * @ktt/domain-shopping —— 代搜需求、候选、报价、派单与履约状态机（ARCH_SPEC §4.1 #8）
 */
export const moduleName = '@ktt/domain-shopping' as const;
export const moduleDescription = '代搜需求、候选、报价、派单与履约状态机' as const;

export type ModuleName = typeof moduleName;

export * from './ports/index.ts';
export * from './domain/ids.ts';
export * from './domain/fees.ts';
export * from './domain/order-status.ts';
export * from './application/shopping-request-service.ts';
export * from './application/shopping-quote-service.ts';
export * from './application/shopping-order-service.ts';
export * from './application/dispatch-service.ts';
