/**
 * @ktt/domain-analytics —— 埋点事件接收、漏斗聚合与运营看板（ARCH_SPEC §4.1 #13 / Task 23）
 */
export const moduleName = '@ktt/domain-analytics' as const;
export const moduleDescription = '埋点事件接收、漏斗聚合与运营看板' as const;

export type ModuleName = typeof moduleName;

export * from './ports/index.ts';
export * from './domain/event-names.ts';
export * from './domain/job-types.ts';
export * from './domain/privacy.ts';
export * from './domain/memory-metrics.ts';
export * from './application/ingest-service.ts';
export * from './application/daily-aggregation-service.ts';
export * from './application/retention-service.ts';
export * from './application/memory-metrics-service.ts';
