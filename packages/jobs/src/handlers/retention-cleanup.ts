/**
 * @ktt/jobs / handlers / retention-cleanup —— 保留期批量清理任务（P2-7）。
 *
 * 走 job_queue：handler 幂等，按批量上限删除过期数据并回报删除计数（可观测/可审计）。
 * 覆盖：idempotency_keys、staff_refresh_tokens、shopping_quotes、outbox_events(已发布)、
 * conversations(过期且无引用 → 删除；过期且被 leads/shopping_requests 引用 → 归档)、audit_logs。
 */
import type { ClockPort } from '../ports/index.ts';

export const RETENTION_CLEANUP_JOB_TYPE = 'infra.retention.cleanup';

export interface RetentionSweepInput {
  now: Date;
  batchLimit: number;
  conversationRetentionDays: number;
  auditRetentionYears: number;
  outboxRetentionDays: number;
}

export interface RetentionSweepResult {
  idempotencyKeys: number;
  refreshTokens: number;
  shoppingQuotes: number;
  outboxEvents: number;
  /** 删除的无引用过期对话数。 */
  conversations: number;
  /** 归档的被引用过期对话数（P2-7 子项：不删除、不置空外键）。 */
  conversationsArchived: number;
  /** 归档对话中被清除正文的消息数（P1-2）。 */
  archivedMessagesPurged: number;
  /** 归档对话中被清空槽位的会话数（P1-2）。 */
  archivedSlotsCleared: number;
  auditLogs: number;
}

export interface RetentionCleanupPort {
  sweep(input: RetentionSweepInput): Promise<RetentionSweepResult>;
}

export interface RetentionCleanupDeps {
  retention: RetentionCleanupPort;
  clock: ClockPort;
  /** 单表单次删除上限（批量上限）。默认 500。 */
  batchLimit?: number;
  conversationRetentionDays: number;
  auditRetentionYears: number;
  /** 已发布 outbox 事件保留天数。默认 7。 */
  outboxRetentionDays?: number;
  /** 每轮结果回调（写日志/指标，审计删除量）。 */
  onSweep?: (result: RetentionSweepResult, at: Date) => void;
}

export interface RetentionCleanupHandler {
  (payload: unknown): Promise<void>;
  /** 测试与离线校验用：直接运行并返回统计。 */
  run(): Promise<RetentionSweepResult>;
}

export function createRetentionCleanupHandler(deps: RetentionCleanupDeps): RetentionCleanupHandler {
  const run = async (): Promise<RetentionSweepResult> => {
    const now = deps.clock.now();
    const result = await deps.retention.sweep({
      now,
      batchLimit: deps.batchLimit ?? 500,
      conversationRetentionDays: deps.conversationRetentionDays,
      auditRetentionYears: deps.auditRetentionYears,
      outboxRetentionDays: deps.outboxRetentionDays ?? 7,
    });
    deps.onSweep?.(result, now);
    return result;
  };
  const handler = async (): Promise<void> => {
    await run();
  };
  return Object.assign(handler, { run });
}

export interface RetentionEnqueuePort {
  enqueue(input: { jobType: string; payload: unknown; dedupeKey?: string; runAt?: Date }): Promise<string>;
}

/** 入队周期清理任务：dedupeKey 命中活跃任务时不会重复入队。 */
export function scheduleRetentionCleanup(queue: RetentionEnqueuePort, at?: Date): Promise<string> {
  return queue.enqueue({
    jobType: RETENTION_CLEANUP_JOB_TYPE,
    payload: {},
    dedupeKey: 'retention-cleanup',
    ...(at ? { runAt: at } : {}),
  });
}
