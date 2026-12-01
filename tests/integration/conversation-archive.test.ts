/**
 * 集成测试：过期对话归档（P2-7 子项；用户决策 = 归档）。
 *
 * 断言：
 *  - 被 leads / shopping_requests 以非级联外键引用的过期对话 → 归档（archived_at 非空），
 *    且不删除、外键不被置空（线索与代搜请求仍可追溯）；
 *  - 无任何引用的过期对话 → 删除；
 *  - 未过期对话既不归档也不删除；
 *  - 归档幂等：重复清理不会重复改写归档时间。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { createRetentionCleanupHandler } from '../../packages/jobs/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
const DAY_MS = 24 * 60 * 60 * 1000;
const createdVisitors: string[] = [];
const createdMerchants: string[] = [];
const createdLeads: string[] = [];
const createdShoppingRequests: string[] = [];
const createdConversations: string[] = [];

let context: DbContext;
let repositories: Repositories;

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-conversation-archive' });
  repositories = createRepositories(context.db);
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (createdLeads.length > 0) await context.pool.query('DELETE FROM leads WHERE id = ANY($1::uuid[])', [createdLeads]);
  if (createdShoppingRequests.length > 0)
    await context.pool.query('DELETE FROM shopping_requests WHERE id = ANY($1::uuid[])', [createdShoppingRequests]);
  if (createdConversations.length > 0)
    await context.pool.query('DELETE FROM conversations WHERE id = ANY($1::uuid[])', [createdConversations]);
  if (createdMerchants.length > 0) await context.pool.query('DELETE FROM merchants WHERE id = ANY($1::uuid[])', [createdMerchants]);
  if (createdVisitors.length > 0) await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [createdVisitors]);
  await context.close();
});

async function newVisitor(): Promise<string> {
  const res = await context.pool.query<{ id: string }>("INSERT INTO visitors (preferred_locale) VALUES ('zh-CN') RETURNING id");
  const id = res.rows[0]!.id;
  createdVisitors.push(id);
  return id;
}

async function newMerchant(): Promise<string> {
  const res = await context.pool.query<{ id: string }>(
    "INSERT INTO merchants (category, legal_name, display_name, address_text) VALUES ('hotel', $1, $2, '霍尔果斯口岸') RETURNING id",
    ['L-' + randomUUID().slice(0, 8), 'D-' + randomUUID().slice(0, 8)],
  );
  const id = res.rows[0]!.id;
  createdMerchants.push(id);
  return id;
}

async function newConversation(visitorId: string, startedAt: Date): Promise<string> {
  const res = await context.pool.query<{ id: string }>(
    'INSERT INTO conversations (visitor_id, channel, locale, started_at) VALUES ($1, $2, $3, $4) RETURNING id',
    [visitorId, 'h5', 'zh-CN', startedAt],
  );
  const id = res.rows[0]!.id;
  createdConversations.push(id);
  return id;
}

function buildHandler(now: Date) {
  return createRetentionCleanupHandler({
    retention: repositories.retention,
    clock: { now: () => now },
    batchLimit: 100,
    conversationRetentionDays: 180,
    auditRetentionYears: 3,
    outboxRetentionDays: 7,
  });
}

async function archivedAtOf(id: string): Promise<Date | null | undefined> {
  const res = await context.pool.query<{ archived_at: Date | null }>('SELECT archived_at FROM conversations WHERE id = $1', [id]);
  return res.rows.length === 0 ? undefined : res.rows[0]!.archived_at;
}

describe('过期对话归档（P2-7 子项）', () => {
  it('被引用的过期对话归档（保留外键），无引用者删除，未过期者不动', async () => {
    const now = new Date();
    const expired = new Date(now.getTime() - 400 * DAY_MS);
    const recent = new Date(now.getTime() - 1 * DAY_MS);

    const visitorId = await newVisitor();
    const referencedByLead = await newConversation(visitorId, expired);
    const referencedByShopping = await newConversation(visitorId, expired);
    const unreferenced = await newConversation(visitorId, expired);
    const recentConversation = await newConversation(visitorId, recent);

    const merchantId = await newMerchant();
    const lead = await context.pool.query<{ id: string }>(
      "INSERT INTO leads (visitor_id, merchant_id, conversation_id, lead_type, source_channel) VALUES ($1, $2, $3, 'phone', 'h5') RETURNING id",
      [visitorId, merchantId, referencedByLead],
    );
    createdLeads.push(lead.rows[0]!.id);
    const request = await context.pool.query<{ id: string }>(
      'INSERT INTO shopping_requests (request_no, visitor_id, conversation_id, locale, original_text) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      ['p2-7-' + randomUUID().slice(0, 12), visitorId, referencedByShopping, 'zh-CN', '代购不锈钢真空保温杯'],
    );
    createdShoppingRequests.push(request.rows[0]!.id);

    const result = await buildHandler(now).run();
    expect(result.conversationsArchived).toBeGreaterThanOrEqual(2);

    // 被引用 → 归档且存活；外键未置空。
    const leadArchivedAt = await archivedAtOf(referencedByLead);
    const shoppingArchivedAt = await archivedAtOf(referencedByShopping);
    expect(leadArchivedAt).not.toBeNull();
    expect(leadArchivedAt).not.toBeUndefined();
    expect(shoppingArchivedAt).not.toBeNull();
    // 无引用 → 删除。
    expect(await archivedAtOf(unreferenced)).toBeUndefined();
    // 未过期 → 既不归档也不删除。
    expect(await archivedAtOf(recentConversation)).toBeNull();

    const leadRow = await context.pool.query<{ conversation_id: string | null }>('SELECT conversation_id FROM leads WHERE id = $1', [
      lead.rows[0]!.id,
    ]);
    expect(leadRow.rows[0]!.conversation_id).toBe(referencedByLead);
    const requestRow = await context.pool.query<{ conversation_id: string | null }>(
      'SELECT conversation_id FROM shopping_requests WHERE id = $1',
      [request.rows[0]!.id],
    );
    expect(requestRow.rows[0]!.conversation_id).toBe(referencedByShopping);

    // 幂等：重复清理不改写既有归档时间。
    await buildHandler(now).run();
    expect(await archivedAtOf(referencedByLead)).toEqual(leadArchivedAt);
    expect(await archivedAtOf(referencedByShopping)).toEqual(shoppingArchivedAt);
  });
});
