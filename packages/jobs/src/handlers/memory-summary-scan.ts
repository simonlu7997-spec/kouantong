/**
 * @ktt/jobs / handlers / memory-summary-scan —— 增量摘要的调度入口（2026-11-09 补齐）。
 *
 * 背景：`memory.summary.incremental` 的 handler 与 `scheduleConversationMemorySummary` 早已存在，
 * 但**没有任何代码入队**（`MEMORY_SUMMARY_INTERVAL_MINUTES` 也无消费者），导致
 * `MEMORY_SUMMARY_STAGE3_ENABLED=true` 时摘要表恒为 0 行、L2 读取永远空集合。
 *
 * 本 handler 承担唯一入队职责：周期扫描「有新消息且同意有效」的会话，逐会话调用
 * `scheduleConversationMemorySummary`（dedupeKey 按会话隔离，重复扫描不会重复入队）。
 * 自身不调用模型：模型调用只发生在 `memory.summary.incremental` 内，保持每作业一次调用。
 */
import type { ClockPort } from '../ports/index.ts';
import { systemClock } from '../ports/index.ts';
import {
  CONVERSATION_MEMORY_SUMMARY_JOB_TYPE,
  scheduleConversationMemorySummary,
  type MemorySummaryEnqueuePort,
} from './conversation-memory-summary.ts';

export const MEMORY_SUMMARY_SCAN_JOB_TYPE = 'memory.summary.scan';

/** 每轮最多处理的会话数（避免单次扫描长时间占用消费循环）。 */
export const DEFAULT_MEMORY_SUMMARY_SCAN_LIMIT = 50;

export interface MemorySummaryScanStorePort {
  /** 待摘要会话 id（不含正文）；选取条件见 @ktt/db 实现注释。 */
  listPendingConversations(input: { limit: number }): Promise<string[]>;
}

export interface MemorySummaryScanResult {
  candidates: number;
  enqueued: number;
  failed: number;
}

export interface MemorySummaryScanHandlerDeps {
  store: MemorySummaryScanStorePort;
  queue: MemorySummaryEnqueuePort;
  clock?: ClockPort;
  limit?: number;
  /**
   * 允许的入队失败数（默认 0，即任何失败都算异常）。
   *
   * 超过阈值时扫描任务会抛错，交给队列的指数退避 + 死信机制重试与告警，
   * 避免「个别会话入队失败被静默吞掉、只能等下一个扫描周期」的漏处理（P3-3）。
   */
  failureThreshold?: number;
  /** 每轮回调（日志/指标）。 */
  onScan?: (result: MemorySummaryScanResult, at: Date) => void;
}

export interface MemorySummaryScanHandler {
  (payload: unknown): Promise<void>;
  run(): Promise<MemorySummaryScanResult>;
}

function readLimit(payload: unknown, fallback: number): number {
  if (payload === null || typeof payload !== 'object') return fallback;
  const value = (payload as { limit?: unknown }).limit;
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const limit = Math.trunc(value);
  return limit >= 1 && limit <= 500 ? limit : fallback;
}

export function createMemorySummaryScanHandler(
  deps: MemorySummaryScanHandlerDeps,
): MemorySummaryScanHandler {
  const clock = deps.clock ?? systemClock;
  const defaultLimit = deps.limit ?? DEFAULT_MEMORY_SUMMARY_SCAN_LIMIT;

  const runFor = async (
    limit: number,
  ): Promise<{ result: MemorySummaryScanResult; failedIds: string[] }> => {
    const at = clock.now();
    const conversationIds = await deps.store.listPendingConversations({ limit });
    let enqueued = 0;
    let failed = 0;
    // 失败会话 id 只进错误信息（不改变 MemorySummaryScanResult 的公共形状）。
    const failedIds: string[] = [];
    for (const conversationId of conversationIds) {
      try {
        await scheduleConversationMemorySummary(deps.queue, conversationId);
        enqueued += 1;
      } catch {
        // 单会话入队失败不影响其余会话继续处理；失败会被计数并在 handler 层收口。
        failed += 1;
        if (failedIds.length < 20) failedIds.push(conversationId);
      }
    }
    const result: MemorySummaryScanResult = {
      candidates: conversationIds.length,
      enqueued,
      failed,
    };
    deps.onScan?.(result, at);
    return { result, failedIds };
  };

  const run = async (): Promise<MemorySummaryScanResult> => (await runFor(defaultLimit)).result;

  const handler = async (payload: unknown): Promise<void> => {
    const { result, failedIds } = await runFor(readLimit(payload, defaultLimit));
    const threshold = deps.failureThreshold ?? 0;
    if (result.failed > threshold) {
      const sample = failedIds.length > 0 ? '：' + failedIds.join(', ') : '';
      throw new Error(
        'memory-summary-scan 入队失败 ' +
          String(result.failed) +
          '/' +
          String(result.candidates) +
          '（阈值 ' +
          String(threshold) +
          '）' +
          sample,
      );
    }
  };
  return Object.assign(handler, { run });
}

/** 供装配层断言：扫描任务永远指向已注册的增量摘要任务类型。 */
export const MEMORY_SUMMARY_SCAN_TARGET_JOB_TYPE = CONVERSATION_MEMORY_SUMMARY_JOB_TYPE;
