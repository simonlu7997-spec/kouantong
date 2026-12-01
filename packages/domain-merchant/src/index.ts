/**
 * @ktt/domain-merchant —— 宾馆/餐饮/休闲资料、三语内容、Offering 与订阅（ARCH_SPEC §4.1 #6）
 */
export const moduleName = '@ktt/domain-merchant' as const;
export const moduleDescription = '宾馆/餐饮/休闲资料、三语内容、Offering 与订阅' as const;

export type ModuleName = typeof moduleName;

export * from './ports/index.ts';
export * from './domain/catalog.ts';
export * from './application/merchant-service.ts';
export * from './application/offering-service.ts';
export * from './application/menu-category-service.ts';
export * from './application/business-hours.ts';
export * from './application/subscription-service.ts';
export * from './application/merchant-query.ts';
