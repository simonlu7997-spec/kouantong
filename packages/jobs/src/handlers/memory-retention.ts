/**
 * @ktt/jobs / handlers / memory-retention —— 固定 180 天摘要过期清理（任务 30 / Memory Gate 3）。
 *
 * 走 job_queue：handler 幂等，按批量上限把 `expires_at <= now()` 且仍 active 的摘要
 * 置为 status='deleted' 并清空摘要内容（按 §6 DDL 语义：summary_text / summary_structured /
 * intent_tags / source_last_message_id 清空，写 deleted_at），回报清理计数。
 * 只去标识化、绝不继续个性化使用；重复执行不重复计数（第二次为 0）。
 * 本包零依赖：端口为结构化本地接口，由 @ktt/db 结构化满足（同 retention-cleanup）。
 */
import type { ClockPort } from '../ports/index.ts';

export const MEMORY_RETENTION_JOB_TYPE = 'memory.summary.retention';

export interface MemorySummaryRetentionPort {
  /** 批量去标识化过期摘要；返回本次清理条数（幂等）。 */
  sweepExpired(input: { now: Date; batchLimit: number }): Promise<{ expiredSummaries: number }>;
}

export interface MemoryRetentionDeps {
  retention: MemorySummaryRetentionPort;
  clock?: ClockPort;
  /** 单轮清理上限（批量上限）。默认 500。 */
  batchLimit?: number;
  /** 每轮结果回调（写日志/指标，审计清理量）。 */
  onSweep?: (result: { expiredSummaries: number }, at: Date) => void;
}

export interface MemoryRetentionHandler {
  (payload: unknown): Promise<void>;
  /** 测试与离线校验用：直接运行并返回统计。 */
  run(): Promise<{ expiredSummaries: number }>;
}

export function createMemoryRetentionHandler(deps: MemoryRetentionDeps): MemoryRetentionHandler {
  const run = async (): Promise<{ expiredSummaries: number }> => {
    const now = deps.clock?.now() ?? new Date();
    const result = await deps.retention.sweepExpired({
      now,
      batchLimit: deps.batchLimit ?? 500,
    });
    deps.onSweep?.(result, now);
    return result;
  };
  const handler = async (): Promise<void> => {
    await run();
  };
  return Object.assign(handler, { run });
}

export interface MemoryRetentionEnqueuePort {
  enqueue(input: { jobType: string; payload: unknown; dedupeKey?: string; runAt?: Date }): Promise<string>;
}

/** 入队周期清理任务：dedupeKey 命中活跃任务时不会重复入队。 */
export function scheduleMemoryRetention(queue: MemoryRetentionEnqueuePort, at?: Date): Promise<string> {
  return queue.enqueue({
    jobType: MEMORY_RETENTION_JOB_TYPE,
    payload: {},
    dedupeKey: 'memory-retention',
    ...(at ? { runAt: at } : {}),
  });
}
