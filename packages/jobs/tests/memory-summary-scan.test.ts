/**
 * 扫描 handler 单测（2026-11-09 调度补齐）：
 * 逐会话入队增量摘要、dedupeKey 隔离、失败隔离、limit 上限与开关语义。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MEMORY_SUMMARY_SCAN_LIMIT,
  MEMORY_SUMMARY_SCAN_JOB_TYPE,
  MEMORY_SUMMARY_SCAN_TARGET_JOB_TYPE,
  createMemorySummaryScanHandler,
} from '../src/handlers/memory-summary-scan.ts';
import { CONVERSATION_MEMORY_SUMMARY_JOB_TYPE } from '../src/handlers/conversation-memory-summary.ts';

interface Enqueued {
  jobType: string;
  payload: unknown;
  dedupeKey?: string;
}

function makeQueue(options: { failOn?: string } = {}) {
  const enqueued: Enqueued[] = [];
  return {
    enqueued,
    async enqueue(input: { jobType: string; payload: unknown; dedupeKey?: string }) {
      if (options.failOn !== undefined && JSON.stringify(input.payload).includes(options.failOn)) {
        throw new Error('enqueue_failed');
      }
      enqueued.push(input);
      return 'job-' + enqueued.length;
    },
  };
}

describe('memory.summary.scan handler', () => {
  it('扫描任务类型与目标任务类型恒定对齐（防止装配漂移）', () => {
    expect(MEMORY_SUMMARY_SCAN_TARGET_JOB_TYPE).toBe(CONVERSATION_MEMORY_SUMMARY_JOB_TYPE);
    expect(MEMORY_SUMMARY_SCAN_JOB_TYPE).toBe('memory.summary.scan');
  });

  it('逐会话入队增量摘要，dedupeKey 按会话隔离', async () => {
    const queue = makeQueue();
    const handler = createMemorySummaryScanHandler({
      store: { listPendingConversations: async () => ['conv-a', 'conv-b'] },
      queue,
    });

    const result = await handler.run();

    expect(result).toEqual({ candidates: 2, enqueued: 2, failed: 0 });
    expect(queue.enqueued.map((item) => item.jobType)).toEqual([
      CONVERSATION_MEMORY_SUMMARY_JOB_TYPE,
      CONVERSATION_MEMORY_SUMMARY_JOB_TYPE,
    ]);
    expect(queue.enqueued.map((item) => item.dedupeKey)).toEqual([
      'memory-summary:conv-a',
      'memory-summary:conv-b',
    ]);
    expect(queue.enqueued.map((item) => item.payload)).toEqual([
      { conversationId: 'conv-a' },
      { conversationId: 'conv-b' },
    ]);
  });

  it('单会话入队失败不影响其余会话，并计入 failed', async () => {
    const queue = makeQueue({ failOn: 'conv-bad' });
    const handler = createMemorySummaryScanHandler({
      store: { listPendingConversations: async () => ['conv-bad', 'conv-ok'] },
      queue,
    });

    const result = await handler.run();

    expect(result).toEqual({ candidates: 2, enqueued: 1, failed: 1 });
    expect(queue.enqueued).toHaveLength(1);
    expect(queue.enqueued[0]!.payload).toEqual({ conversationId: 'conv-ok' });
  });

  it('入队失败超过阈值时 handler 抛错，交给队列退避与告警（P3-3）', async () => {
    const queue = makeQueue({ failOn: 'conv-bad' });
    const handler = createMemorySummaryScanHandler({
      store: { listPendingConversations: async () => ['conv-bad', 'conv-ok'] },
      queue,
    });

    await expect(handler({})).rejects.toThrow(/memory-summary-scan 入队失败 1\/2/);
    // 其余会话仍然被正常入队，失败不会阻断本轮处理。
    expect(queue.enqueued).toHaveLength(1);
  });

  it('失败数在阈值内时 handler 正常结束（可放宽）', async () => {
    const queue = makeQueue({ failOn: 'conv-bad' });
    const handler = createMemorySummaryScanHandler({
      store: { listPendingConversations: async () => ['conv-bad', 'conv-ok'] },
      queue,
      failureThreshold: 1,
    });

    await expect(handler({})).resolves.toBeUndefined();
  });

  it('全部成功时 handler 不抛错', async () => {
    const queue = makeQueue();
    const handler = createMemorySummaryScanHandler({
      store: { listPendingConversations: async () => ['conv-a', 'conv-b'] },
      queue,
    });

    await expect(handler({})).resolves.toBeUndefined();
    expect(queue.enqueued).toHaveLength(2);
  });

  it('无待摘要会话时零入队', async () => {
    const queue = makeQueue();
    const handler = createMemorySummaryScanHandler({
      store: { listPendingConversations: async () => [] },
      queue,
    });

    expect(await handler.run()).toEqual({ candidates: 0, enqueued: 0, failed: 0 });
    expect(queue.enqueued).toHaveLength(0);
  });

  it('默认 limit 与 payload limit 传递（越界回退默认值）', async () => {
    const limits: number[] = [];
    const queue = makeQueue();
    const handler = createMemorySummaryScanHandler({
      store: {
        listPendingConversations: async ({ limit }) => {
          limits.push(limit);
          return [];
        },
      },
      queue,
      limit: 7,
    });

    await handler({ limit: 3 });
    await handler({ limit: 0 });
    await handler({ limit: 9999 });
    await handler('not-an-object');
    await handler.run();

    expect(limits).toEqual([3, 7, 7, 7, 7]);
    expect(DEFAULT_MEMORY_SUMMARY_SCAN_LIMIT).toBe(50);
  });
});
