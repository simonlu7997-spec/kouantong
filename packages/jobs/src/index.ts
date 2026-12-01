/**
 * @ktt/jobs —— PostgreSQL 队列、重试、定时任务与 Outbox 投递（ARCH_SPEC §4.1 #15）
 */
export const moduleName = '@ktt/jobs' as const;
export const moduleDescription = 'PostgreSQL 队列、重试、定时任务与 Outbox 投递' as const;

export type ModuleName = typeof moduleName;

export * from './ports/index.ts';
export * from './application/worker.ts';
export * from './application/heartbeat.ts';
export * from './application/runner.ts';
export * from './handlers/retention-cleanup.ts';
export * from './handlers/conversation-memory-summary.ts';
export * from './handlers/memory-retention.ts';
export * from './handlers/detail-lead-retention.ts';
export * from './handlers/memory-summary-scan.ts';
export * from './handlers/ride-expiry.ts';
