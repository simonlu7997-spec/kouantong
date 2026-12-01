/**
 * @ktt/db — Kysely 类型、SQL migration、事务与仓储实现（ARCH_SPEC §6）
 */
export const moduleName = '@ktt/db' as const;
export const moduleDescription = 'Kysely 类型、SQL migration、事务与仓储实现（ARCH_SPEC §6）' as const;
export type ModuleName = typeof moduleName;

export * from './types.ts';
export * from './errors.ts';
export * from './records.ts';
export * from './client.ts';
export * from './transaction.ts';
export * from './migrator.ts';
export * from './repositories/index.ts';
