/**
 * 任务 30 / Memory Gate 3 —— 作业单测（离线，不触达数据库/外网）。
 *
 * 覆盖：
 *  - 增量摘要幂等（同会话无新增消息不重复生成、不插入第二条）；
 *  - source_message_count 恒 > 0（无消息即跳过，绝不写 0）；
 *  - 同意门控（无有效同意不生成、不写库）；
 *  - 固定 180 天过期清理：批量上限、幂等、回报计数。
 */
import { describe, expect, it } from 'vitest';
import {
  CONVERSATION_MEMORY_SUMMARY_JOB_TYPE,
  MEMORY_RETENTION_JOB_TYPE,
  createConversationMemorySummaryHandler,
  createMemoryRetentionHandler,
  scheduleConversationMemorySummary,
  scheduleMemoryRetention,
  type MemorySummaryStorePort,
} from '../src/index.ts';

interface StoredSummary {
  conversationId: string;
  visitorId: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  text: string;
  structured: Record<string, unknown>;
  intentTags: string[];
  sourceLastMessageId: string | null;
  sourceMessageCount: number;
  modelName: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
}

class FakeStore implements MemorySummaryStorePort {
  readonly rows = new Map<string, StoredSummary>();
  readonly messages: Array<{ id: string; role: string; text: string }> = [];
  readonly calls = { loadSource: 0, upsert: 0 };
  consentActive = true;
  conversationExists = true;

  constructor(private readonly visitorId = 'v-1', private readonly locale: 'zh-CN' | 'ru-RU' | 'kk-KZ' = 'zh-CN') {}

  async getSourceState(conversationId: string): Promise<{ sourceLastMessageId: string | null; sourceMessageCount: number } | null> {
    const row = this.rows.get(conversationId);
    if (!row) return null;
    return { sourceLastMessageId: row.sourceLastMessageId, sourceMessageCount: row.sourceMessageCount };
  }

  async loadSource(input: { conversationId: string; sinceMessageId: string | null }): Promise<{
    visitorId: string;
    locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
    consentActive: boolean;
    lastMessageId: string | null;
    messageCount: number;
    messages: Array<{ id: string; role: string; text: string }>;
  } | null> {
    this.calls.loadSource += 1;
    if (!this.conversationExists) return null;
    const anchorIndex = input.sinceMessageId
      ? this.messages.findIndex((message) => message.id === input.sinceMessageId)
      : -1;
    const window = this.messages.slice(anchorIndex + 1);
    return {
      visitorId: this.visitorId,
      locale: this.locale,
      consentActive: this.consentActive,
      lastMessageId: window.length > 0 ? window[window.length - 1]!.id : null,
      messageCount: window.length,
      messages: window,
    };
  }

  async upsertSummary(input: StoredSummary & { at: Date }): Promise<{ created: boolean }> {
    this.calls.upsert += 1;
    const created = !this.rows.has(input.conversationId);
    this.rows.set(input.conversationId, {
      conversationId: input.conversationId,
      visitorId: input.visitorId,
      locale: input.locale,
      text: input.text,
      structured: input.structured,
      intentTags: input.intentTags,
      sourceLastMessageId: input.sourceLastMessageId,
      sourceMessageCount: input.sourceMessageCount,
      modelName: input.modelName,
      promptTokens: input.promptTokens,
      completionTokens: input.completionTokens,
    });
    return { created };
  }
}

class FakeGenerator {
  readonly model = 'fake-summary';
  calls = 0;
  async summarize(input: { conversationId: string; messages: Array<{ id: string; text: string }> }) {
    this.calls += 1;
    return {
      text: '摘要 ' + input.conversationId,
      structured: {},
      intentTags: ['find_hotel'],
      modelName: this.model,
      promptTokens: 10,
      completionTokens: 5,
    };
  }
}

describe('会话增量摘要 handler（任务 30）', () => {
  it('首次生成写入 source_message_count>0；无新增消息再跑幂等跳过，不产生第二条', async () => {
    const store = new FakeStore();
    const generator = new FakeGenerator();
    const handler = createConversationMemorySummaryHandler({ store, generator });
    store.messages.push({ id: 'm1', role: 'user', text: '找宾馆' });

    const first = await handler.run('c-1');
    expect(first.status).toBe('generated');
    expect(first.created).toBe(true);
    expect(first.sourceMessageCount).toBe(1);
    expect(store.rows.size).toBe(1);
    expect(store.rows.get('c-1')!.sourceMessageCount).toBeGreaterThan(0);
    expect(store.rows.get('c-1')!.intentTags).toEqual(['find_hotel']);

    const second = await handler.run('c-1');
    expect(second.status).toBe('skipped_no_increment');
    expect(second.created).toBe(false);
    expect(store.rows.size).toBe(1);
    expect(generator.calls).toBe(1);
  });

  it('新增消息后再次执行更新同一行（唯一约束 → 更新而非插入第二条），计数累加', async () => {
    const store = new FakeStore();
    const generator = new FakeGenerator();
    const handler = createConversationMemorySummaryHandler({ store, generator });
    store.messages.push({ id: 'm1', role: 'user', text: '找宾馆' });
    await handler.run('c-1');
    store.messages.push({ id: 'm2', role: 'assistant', text: '为您找到 3 家' });

    const second = await handler.run('c-1');
    expect(second.status).toBe('generated');
    expect(second.created).toBe(false);
    expect(second.sourceMessageCount).toBe(2);
    expect(store.rows.size).toBe(1);
    expect(store.rows.get('c-1')!.sourceLastMessageId).toBe('m2');
  });

  it('无消息不写库（source_message_count 不为 0）；会话不存在 / 无同意同样跳过', async () => {
    const store = new FakeStore();
    const generator = new FakeGenerator();
    const handler = createConversationMemorySummaryHandler({ store, generator });
    expect((await handler.run('c-empty')).status).toBe('skipped_no_increment');
    expect(store.rows.size).toBe(0);

    store.conversationExists = false;
    expect((await handler.run('c-missing')).status).toBe('skipped_no_conversation');

    store.conversationExists = true;
    store.consentActive = false;
    store.messages.push({ id: 'm1', role: 'user', text: '找宾馆' });
    expect((await handler.run('c-1')).status).toBe('skipped_no_consent');
    expect(store.rows.size).toBe(0);
    expect(generator.calls).toBe(0);
  });

  it('handler(payload) 缺少 conversationId 显式抛错；入队使用按会话隔离的 dedupeKey', async () => {
    const store = new FakeStore();
    const handler = createConversationMemorySummaryHandler({ store, generator: new FakeGenerator() });
    await expect(handler({})).rejects.toThrow(/conversation_id/);

    const enqueued: Array<{ jobType: string; dedupeKey?: string; payload: unknown }> = [];
    await scheduleConversationMemorySummary(
      { enqueue: async (input) => { enqueued.push(input); return 'job-1'; } },
      'c-9',
    );
    expect(enqueued[0]!.jobType).toBe(CONVERSATION_MEMORY_SUMMARY_JOB_TYPE);
    expect(enqueued[0]!.dedupeKey).toBe('memory-summary:c-9');
  });
});

describe('摘要 180 天过期清理 handler（任务 30）', () => {
  it('按批量上限调用、回报清理计数、重复执行为 0（幂等）', async () => {
    let remaining = 3;
    const calls: Array<{ now: Date; batchLimit: number }> = [];
    const handler = createMemoryRetentionHandler({
      retention: {
        sweepExpired: async (input) => {
          calls.push(input);
          const cleaned = Math.min(remaining, input.batchLimit);
          remaining -= cleaned;
          return { expiredSummaries: cleaned };
        },
      },
      batchLimit: 2,
      clock: { now: () => new Date('2026-10-13T00:00:00.000Z') },
    });

    expect((await handler.run()).expiredSummaries).toBe(2);
    expect(calls[0]).toEqual({ now: new Date('2026-10-13T00:00:00.000Z'), batchLimit: 2 });
    expect((await handler.run()).expiredSummaries).toBe(1);
    expect((await handler.run()).expiredSummaries).toBe(0);
    await handler({});
  });

  it('默认批量上限 500；入队使用固定 dedupeKey', async () => {
    const calls: Array<{ batchLimit: number }> = [];
    const handler = createMemoryRetentionHandler({
      retention: { sweepExpired: async (input) => { calls.push({ batchLimit: input.batchLimit }); return { expiredSummaries: 0 }; } },
    });
    await handler.run();
    expect(calls[0]!.batchLimit).toBe(500);

    const enqueued: Array<{ jobType: string; dedupeKey?: string }> = [];
    await scheduleMemoryRetention({ enqueue: async (input) => { enqueued.push(input); return 'job-2'; } });
    expect(enqueued[0]!.jobType).toBe(MEMORY_RETENTION_JOB_TYPE);
    expect(enqueued[0]!.dedupeKey).toBe('memory-retention');
  });
});
