/**
 * @ktt/domain-lead —— 餐饮休闲结构化推荐与电话/导航线索（ARCH_SPEC §4.1 #10）
 */
export const moduleName = '@ktt/domain-lead' as const;
export const moduleDescription = '餐饮休闲结构化推荐与电话/导航线索' as const;

export type ModuleName = typeof moduleName;

export * from './ports/index.ts';
export * from './domain/lead.ts';
export * from './application/lead-service.ts';
export * from './application/lead-search-service.ts';
export * from './application/merchant-dashboard-service.ts';
