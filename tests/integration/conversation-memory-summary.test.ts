/**
 * 集成测试：任务 30 / Memory Gate 3 —— conversation_memory_summaries 迁移逐字落地、
 * 异步增量摘要幂等、按意图最多 2 条检索、固定 180 天过期清理、撤回同意删除与独立回滚开关
 * （ARCH_SPEC §6 第 689–712 行 / §4 第 1044–1053 行 / §7.8）。
 *
 * 真实 PostgreSQL；stub 生成器（离线确定性）。测试数据结束清理。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { ConversationMemoryGate, ProfileMemoryService } from '../../packages/domain-conversation/src/index.ts';
import { StubDeepSeekSummaryGenerator } from '../../packages/adapters/src/index.ts';
import {
  createConversationMemorySummaryHandler,
  createMemoryRetentionHandler,
  type MemorySummaryStorePort,
} from '../../packages/jobs/src/index.ts';
import { buildMemoryUseCases } from '../../apps/api/src/bootstrap/memory.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });

let context: DbContext;
let repositories: Repositories;
let memoryService: ProfileMemoryService;
const visitorIds: string[] = [];
const conversationIds: string[] = [];

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-memory-summary' });
  repositories = createRepositories(context.db);
  memoryService = buildMemoryUseCases({ repositories }).service;
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (visitorIds.length > 0) {
    await context.pool.query('DELETE FROM conversation_memory_summaries WHERE visitor_id = ANY($1::uuid[])', [visitorIds]);
    await context.pool.query('DELETE FROM audit_logs WHERE resource_id = ANY($1::uuid[])', [visitorIds]);
    await context.pool.query('DELETE FROM profile_memory_facts WHERE visitor_id = ANY($1::uuid[])', [visitorIds]);
  }
  if (conversationIds.length > 0) {
    await context.pool.query('DELETE FROM conversation_messages WHERE conversation_id = ANY($1::uuid[])', [conversationIds]);
    await context.pool.query('DELETE FROM conversations WHERE id = ANY($1::uuid[])', [conversationIds]);
  }
  if (visitorIds.length > 0) {
    await context.pool.query('DELETE FROM user_profiles WHERE visitor_id = ANY($1::uuid[])', [visitorIds]);
    await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [visitorIds]);
  }
  await context.close();
});

async function newVisitor(locale: 'zh-CN' | 'ru-RU' | 'kk-KZ' = 'zh-CN', consent = true): Promise<string> {
  const visitor = await repositories.visitors.create({ locale });
  visitorIds.push(visitor.id);
  if (consent) await repositories.visitors.setProfileConsent(visitor.id, true, new Date());
  return visitor.id;
}

async function newConversation(visitorId: string, texts: string[], locale: 'zh-CN' | 'ru-RU' | 'kk-KZ' = 'zh-CN'): Promise<string> {
  const conversation = await repositories.conversations.create({ visitorId, channel: 'h5', locale });
  conversationIds.push(conversation.id);
  for (const text of texts) {
    await repositories.conversationMessages.create({
      conversationId: conversation.id,
      role: 'user',
      locale,
      contentText: text,
    });
  }
  return conversation.id;
}

function makeGate(options: { summaryEnabled?: boolean } = {}): ConversationMemoryGate {
  return new ConversationMemoryGate({
    visitors: repositories.visitors,
    profiles: repositories.profiles,
    summaries: repositories.conversationMemorySummaries,
    ...(options.summaryEnabled === undefined ? {} : { summaryEnabled: options.summaryEnabled }),
  });
}

function makeSummaryHandler(): ReturnType<typeof createConversationMemorySummaryHandler> {
  return createConversationMemorySummaryHandler({
    store: repositories.conversationMemorySummaries as unknown as MemorySummaryStorePort,
    generator: new StubDeepSeekSummaryGenerator(),
  });
}

function makeRetentionHandler(batchLimit = 500): ReturnType<typeof createMemoryRetentionHandler> {
  return createMemoryRetentionHandler({
    retention: repositories.conversationMemorySummaries,
    batchLimit,
  });
}

async function summaryCount(conversationId: string): Promise<number> {
  const result = await context.pool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM conversation_memory_summaries WHERE conversation_id = $1',
    [conversationId],
  );
  return Number(result.rows[0]?.count ?? '0');
}

describe('迁移落地（冻结 DDL 逐字）', () => {
  it('表与 3 个索引存在，列约束生效', async () => {
    const indexes = await context.pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'conversation_memory_summaries' ORDER BY indexname",
    );
    const names = indexes.rows.map((row) => row.indexname);
    expect(names).toContain('idx_conversation_memory_summary_conversation');
    expect(names).toContain('idx_conversation_memory_summary_lookup');
    expect(names).toContain('idx_conversation_memory_summary_tags');
  });

  it('180 天 CHECK 生效：非 180 天的 expires_at 被拒绝（23514）', async () => {
    const visitorId = await newVisitor();
    const conversationId = await newConversation(visitorId, ['找宾馆']);
    await expect(
      context.pool.query(
        `INSERT INTO conversation_memory_summaries
           (visitor_id, conversation_id, summary_locale, summary_text, source_message_count, created_at, expires_at)
         VALUES ($1, $2, 'zh-CN', 'x', 1, now(), now() + interval '179 days')`,
        [visitorId, conversationId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('写入的摘要 expires_at = created_at + 180 days', async () => {
    const visitorId = await newVisitor();
    const conversationId = await newConversation(visitorId, ['找宾馆 2026-10-10']);
    await makeSummaryHandler().run(conversationId);
    const result = await context.pool.query<{ days: string }>(
      'SELECT EXTRACT(EPOCH FROM (expires_at - created_at)) / 86400 AS days FROM conversation_memory_summaries WHERE conversation_id = $1',
      [conversationId],
    );
    const days = Number(result.rows[0]?.days ?? '0');
    expect(days).toBeGreaterThan(179.9);
    expect(days).toBeLessThan(180.1);
  });
});

describe('异步增量摘要', () => {
  it('同会话重复执行幂等：不产生第二条行，无新增消息即跳过', async () => {
    const visitorId = await newVisitor();
    const conversationId = await newConversation(visitorId, ['找宾馆', '预算 500']);
    const handler = makeSummaryHandler();

    const first = await handler.run(conversationId);
    expect(first.status).toBe('generated');
    expect(first.created).toBe(true);
    expect(first.sourceMessageCount).toBe(2);
    expect(await summaryCount(conversationId)).toBe(1);

    const second = await handler.run(conversationId);
    expect(second.status).toBe('skipped_no_increment');
    expect(second.created).toBe(false);
    expect(await summaryCount(conversationId)).toBe(1);

    // 新增消息 → 仍只有一行，计数与来源游标前进。
    await repositories.conversationMessages.create({
      conversationId,
      role: 'assistant',
      locale: 'zh-CN',
      contentText: '为您找到 3 家宾馆',
    });
    const third = await handler.run(conversationId);
    expect(third.status).toBe('generated');
    expect(third.created).toBe(false);
    expect(third.sourceMessageCount).toBe(3);
    expect(await summaryCount(conversationId)).toBe(1);
  });

  it('source_message_count 恒 > 0：无消息的会话不落库', async () => {
    const visitorId = await newVisitor();
    const conversationId = await newConversation(visitorId, []);
    const result = await makeSummaryHandler().run(conversationId);
    expect(result.status).toBe('skipped_no_increment');
    expect(await summaryCount(conversationId)).toBe(0);

    await repositories.conversationMessages.create({
      conversationId,
      role: 'user',
      locale: 'zh-CN',
      contentText: '找宾馆',
    });
    const generated = await makeSummaryHandler().run(conversationId);
    expect(generated.sourceMessageCount).toBeGreaterThan(0);
  });

  it('无有效同意时不生成、不写库', async () => {
    const visitorId = await newVisitor('zh-CN', false);
    const conversationId = await newConversation(visitorId, ['找宾馆']);
    const result = await makeSummaryHandler().run(conversationId);
    expect(result.status).toBe('skipped_no_consent');
    expect(await summaryCount(conversationId)).toBe(0);
  });
});

describe('按意图最多 2 条检索', () => {
  it('只读 active + 未过期 + 意图匹配，且每轮最多 2 条；跨访客不可见', async () => {
    const visitorA = await newVisitor();
    for (let index = 0; index < 3; index += 1) {
      const conversationId = await newConversation(visitorA, ['找宾馆 ' + index, '霍尔果斯口岸']);
      await makeSummaryHandler().run(conversationId);
    }
    const visitorB = await newVisitor();
    await makeSummaryHandler().run(await newConversation(visitorB, ['找宾馆 我只住一家']));

    const gate = makeGate();
    const contextA = await gate.loadContext({
      visitorId: visitorA,
      conversationId: 'c1',
      intent: 'find_hotel',
      locale: 'zh-CN',
      summaryLimit: 2,
    });
    expect(contextA.consentActive).toBe(true);
    expect(contextA.summaries).toHaveLength(2);
    expect(contextA.summaries.every((summary) => summary.intent === 'find_hotel')).toBe(true);

    // 意图不匹配 → 零命中。
    const mismatch = await gate.loadContext({
      visitorId: visitorA,
      conversationId: 'c1',
      intent: 'find_food',
      locale: 'zh-CN',
      summaryLimit: 2,
    });
    expect(mismatch.summaries).toHaveLength(0);

    // 跨访客不可见：B 只看到自己的 1 条，绝不含 A 的摘要。
    const contextB = await gate.loadContext({
      visitorId: visitorB,
      conversationId: 'c2',
      intent: 'find_hotel',
      locale: 'zh-CN',
      summaryLimit: 2,
    });
    expect(contextB.summaries).toHaveLength(1);
    const idsA = new Set(contextA.summaries.map((summary) => summary.id));
    expect(contextB.summaries.every((summary) => !idsA.has(summary.id))).toBe(true);
  });
});

describe('固定 180 天过期清理', () => {
  it('清理过期摘要后检索零命中，且按 DDL 语义去标识化', async () => {
    const visitorId = await newVisitor();
    const conversationId = await newConversation(visitorId, ['找宾馆 老会话']);
    await makeSummaryHandler().run(conversationId);

    const gate = makeGate();
    const before = await gate.loadContext({
      visitorId,
      conversationId,
      intent: 'find_hotel',
      locale: 'zh-CN',
      summaryLimit: 2,
    });
    expect(before.summaries).toHaveLength(1);

    // 回拨 181 天（保持 expires_at = created_at + 180 days 约束），使其过期。
    await context.pool.query(
      `UPDATE conversation_memory_summaries
          SET created_at = now() - interval '181 days',
              expires_at = now() - interval '1 day',
              updated_at = now()
        WHERE conversation_id = $1`,
      [conversationId],
    );

    const swept = await makeRetentionHandler().run();
    expect(swept.expiredSummaries).toBeGreaterThanOrEqual(1);
    // 幂等：重复执行为 0。
    expect((await makeRetentionHandler().run()).expiredSummaries).toBe(0);

    const row = await context.pool.query<{ status: string; summary_text: string | null; text_null: boolean; deleted_at: Date | null }>(
      `SELECT status, summary_text, (summary_text IS NULL) AS text_null, deleted_at
         FROM conversation_memory_summaries WHERE conversation_id = $1`,
      [conversationId],
    );
    expect(row.rows[0]!.status).toBe('deleted');
    expect(row.rows[0]!.text_null).toBe(true);
    expect(row.rows[0]!.deleted_at).not.toBeNull();

    const after = await gate.loadContext({
      visitorId,
      conversationId,
      intent: 'find_hotel',
      locale: 'zh-CN',
      summaryLimit: 2,
    });
    expect(after.summaries).toHaveLength(0);
  });
});

describe('撤回同意与独立回滚开关', () => {
  it('撤回同意后摘要被删且检索零命中', async () => {
    const visitorId = await newVisitor();
    const conversationId = await newConversation(visitorId, ['找宾馆 撤回测试']);
    await makeSummaryHandler().run(conversationId);

    const gate = makeGate();
    const before = await gate.loadContext({ visitorId, conversationId, intent: 'find_hotel', locale: 'zh-CN', summaryLimit: 2 });
    expect(before.summaries).toHaveLength(1);

    // 撤回同意（与 §2.4 一致）：先标记撤回（同意端点/仓储），再执行清空事实 + 删除摘要。
    await repositories.visitors.setProfileConsent(visitorId, false, new Date());
    const cleanup = await memoryService.revokeCleanup({ visitorId });
    expect(cleanup.summariesDeleted).toBeGreaterThanOrEqual(1);
    expect(await summaryCount(conversationId)).toBe(0);

    const after = await gate.loadContext({ visitorId, conversationId, intent: 'find_hotel', locale: 'zh-CN', summaryLimit: 2 });
    expect(after.consentActive).toBe(false);
    expect(after.summaries).toHaveLength(0);
  });

  it('阶段 3 开关关闭时 L2 恒空（阶段 1 行为），打开后可见', async () => {
    const visitorId = await newVisitor();
    const conversationId = await newConversation(visitorId, ['找宾馆 开关测试']);
    await makeSummaryHandler().run(conversationId);

    const off = makeGate({ summaryEnabled: false });
    const offContext = await off.loadContext({ visitorId, conversationId, intent: 'find_hotel', locale: 'zh-CN', summaryLimit: 2 });
    expect(offContext.consentActive).toBe(true);
    expect(offContext.summaries).toHaveLength(0);

    const on = makeGate({ summaryEnabled: true });
    const onContext = await on.loadContext({ visitorId, conversationId, intent: 'find_hotel', locale: 'zh-CN', summaryLimit: 2 });
    expect(onContext.summaries).toHaveLength(1);
  });
});
