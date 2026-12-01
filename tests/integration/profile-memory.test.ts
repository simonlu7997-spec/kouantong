/**
 * 集成测试：任务 29 / Memory Gate 2 —— 画像事实来源追溯、冲突覆盖、纠正白名单、
 * 删除幂等、撤回同意清理与 DDL CHECK 约束（ARCH_SPEC §6 第 643–687 行 / §7.3 / §4 第 1044 行）。
 *
 * 真实 PostgreSQL；HTTP 层走 requireVisitor 签名 Cookie。测试数据结束清理。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { ProfileMemoryService } from '../../packages/domain-conversation/src/index.ts';
import { signVisitorCookie } from '../../packages/domain-identity/src/index.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildMemoryUseCases } from '../../apps/api/src/bootstrap/memory.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });

let context: DbContext;
let repositories: Repositories;
let service: ProfileMemoryService;
const visitorIds: string[] = [];
const conversationIds: string[] = [];

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-profile-memory' });
  repositories = createRepositories(context.db);
  service = buildMemoryUseCases({ repositories }).service;
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (visitorIds.length > 0) {
    await context.pool.query('DELETE FROM audit_logs WHERE resource_id = ANY($1::uuid[])', [visitorIds]);
    await context.pool.query('DELETE FROM profile_memory_facts WHERE visitor_id = ANY($1::uuid[])', [visitorIds]);
    await context.pool.query('DELETE FROM conversation_messages WHERE conversation_id = ANY($1::uuid[])', [conversationIds]);
    await context.pool.query('DELETE FROM conversations WHERE id = ANY($1::uuid[])', [conversationIds]);
    await context.pool.query('DELETE FROM user_profiles WHERE visitor_id = ANY($1::uuid[])', [visitorIds]);
    await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [visitorIds]);
  }
  await context.close();
});

async function newVisitor(): Promise<string> {
  const visitor = await repositories.visitors.create({ locale: 'ru-RU' });
  visitorIds.push(visitor.id);
  // P2-13：写画像事实前必须有生效同意（撤回后即使清理任务失败也不得再写）。
  // 这些用例验证的是来源追溯/冲突覆盖，不是同意门控本身，因此显式授权。
  await repositories.visitors.setProfileConsent(visitor.id, true, new Date());
  return visitor.id;
}

/** 造一个真实会话消息，供 explicit_message 来源外键使用。 */
async function newMessage(visitorId: string): Promise<string> {
  const conversation = await repositories.conversations.create({ visitorId, channel: 'h5', locale: 'ru-RU' });
  conversationIds.push(conversation.id);
  const message = await repositories.conversationMessages.create({
    conversationId: conversation.id,
    role: 'user',
    locale: 'ru-RU',
    contentText: '我想走霍尔果斯到阿拉木图',
  });
  return message.id;
}

async function newServer() {
  const httpContext = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-profile-memory-http' });
  const httpRepositories = createRepositories(httpContext.db);
  const identity = buildIdentityUseCases({ env, repositories: httpRepositories });
  const memory = buildMemoryUseCases({ repositories: httpRepositories });
  const app = await buildServer({
    env,
    context: httpContext,
    identity,
    memory,
    idempotency: httpRepositories.idempotency,
  });
  await app.ready();
  return { app, identity };
}

function cookieFor(visitorId: string, secret: string): string {
  return 'kt_vid=' + signVisitorCookie(visitorId, secret);
}

describe('画像事实写入与来源追溯（服务层）', () => {
  it('explicit_message 高置信度生效并保留来源；行为推断低置信度落 candidate', async () => {
    const visitorId = await newVisitor();
    const messageId = await newMessage(visitorId);

    const route = await service.recordFact({
      visitorId,
      factKey: 'route',
      value: '霍尔果斯 -> 阿拉木图',
      valueLocale: 'zh-CN',
      sourceType: 'explicit_message',
      sourceMessageId: messageId,
      confidence: 0.92,
    });
    expect(route.status).toBe('active');
    expect(route.type).toBe('fact');
    expect(route.factKey).toBe('route');
    expect(route.value).toBe('霍尔果斯 -> 阿拉木图');
    expect(route.source.type).toBe('explicit_message');
    expect(route.source.messageId).toBe(messageId);
    expect(route.confirmedAt).not.toBeNull();

    const inferred = await service.recordFact({
      visitorId,
      factKey: 'dining_preference',
      value: '偏好清真餐',
      sourceType: 'behavior_inference',
      confidence: 0.4,
    });
    expect(inferred.status).toBe('candidate');
    expect(inferred.confirmedAt).toBeNull();

    const listed = await service.list({ visitorId, pageSize: 20 });
    const byKey = new Map(listed.items.map((item) => [item.factKey, item]));
    expect(byKey.get('route')?.source.messageId).toBe(messageId);
    expect(listed.items).toHaveLength(2);
  });

  it('explicit_message 缺少 source_message_id 被拒（KTT_1000）', async () => {
    const visitorId = await newVisitor();
    await expect(
      service.recordFact({
        visitorId,
        factKey: 'route',
        value: 'x',
        sourceType: 'explicit_message',
        confidence: 0.9,
      }),
    ).rejects.toMatchObject({ code: 'KTT_1000' });
  });

  it('同 fact_key 高置信度覆盖：旧行 superseded（留痕），新行 active', async () => {
    const visitorId = await newVisitor();
    const first = await service.recordFact({
      visitorId,
      factKey: 'vehicle_type',
      value: 'SUV',
      sourceType: 'preferences_api',
      confidence: 0.9,
    });
    const second = await service.recordFact({
      visitorId,
      factKey: 'vehicle_type',
      value: '冷链卡车',
      sourceType: 'preferences_api',
      confidence: 0.95,
    });
    expect(first.status).toBe('active');
    expect(second.status).toBe('active');

    const active = await service.list({ visitorId, status: 'active' });
    expect(active.items.map((item) => item.value)).toEqual(['冷链卡车']);
    const superseded = await service.list({ visitorId, status: 'superseded' });
    expect(superseded.items.map((item) => item.id)).toEqual([first.id]);
  });
});

describe('记忆 HTTP 端点（真实 Fastify + PostgreSQL）', () => {
  it('GET 仅返回当前访客；PATCH 纠正成功且同键同结果；白名单外与版本冲突被拒', async () => {
    const { app, identity } = await newServer();
    try {
      const visitorId = await newVisitor();
      const other = await newVisitor();
      await repositories.visitors.setProfileConsent(visitorId, true, new Date());
      await repositories.visitors.setProfileConsent(other, true, new Date());
      const cookie = cookieFor(visitorId, identity.visitorCookieSecret);

      const fact = await service.recordFact({
        visitorId,
        factKey: 'price_band',
        value: 'mid',
        sourceType: 'preferences_api',
        confidence: 0.9,
      });

      // GET 仅当前访客
      const listed = await app.inject({ method: 'GET', url: '/api/v1/me/memories', headers: { cookie } });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().data.items.map((item: { id: string }) => item.id)).toEqual([fact.id]);
      // type=summary 阶段 3 前安全返回空集合
      const summaries = await app.inject({ method: 'GET', url: '/api/v1/me/memories?type=summary', headers: { cookie } });
      expect(summaries.json().data.items).toEqual([]);
      // 跨访客不可见
      const otherCookie = cookieFor(other, identity.visitorCookieSecret);
      const otherList = await app.inject({ method: 'GET', url: '/api/v1/me/memories', headers: { cookie: otherCookie } });
      expect(otherList.json().data.items).toEqual([]);
      // 未认证
      const anonymous = await app.inject({ method: 'GET', url: '/api/v1/me/memories' });
      expect(anonymous.statusCode).toBe(401);
      expect(anonymous.json().error.code).toBe('KTT_1001');

      // PATCH 纠正成功
      const key = 'it29-patch-' + randomUUID();
      const payload = { value: 'premium', locale: 'ru-RU', expectedUpdatedAt: fact.updatedAt };
      const corrected = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie, 'idempotency-key': key },
        payload,
      });
      expect(corrected.statusCode).toBe(200);
      expect(corrected.json().data.memory.value).toBe('premium');
      expect(corrected.json().data.memory.status).toBe('active');
      expect(corrected.json().data.memory.source.type).toBe('operator_correction');

      // 同键同请求体 → 同一纠正结果（幂等重放）
      const replay = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie, 'idempotency-key': key },
        payload,
      });
      expect(replay.statusCode).toBe(200);
      expect(replay.json().data.memory.updatedAt).toBe(corrected.json().data.memory.updatedAt);

      // 同键不同请求体 → KTT_1004
      const conflict = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie, 'idempotency-key': key },
        payload: { ...payload, value: 'budget' },
      });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().error.code).toBe('KTT_1004');

      // 白名单外取值（价格带自由文本）→ KTT_1000
      const rejected = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie, 'idempotency-key': 'it29-reject-' + randomUUID() },
        payload: { value: '便宜点', expectedUpdatedAt: corrected.json().data.memory.updatedAt },
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().error.code).toBe('KTT_1000');

      // 版本冲突 → KTT_1005
      const stale = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie, 'idempotency-key': 'it29-stale-' + randomUUID() },
        payload: { value: 'budget', expectedUpdatedAt: '2020-01-01T00:00:00.000Z' },
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe('KTT_1005');

      // 跨访客纠正 → 1003
      const crossed = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie: otherCookie, 'idempotency-key': 'it29-cross-' + randomUUID() },
        payload: { value: 'budget', expectedUpdatedAt: corrected.json().data.memory.updatedAt },
      });
      expect(crossed.statusCode).toBe(404);
      expect(crossed.json().error.code).toBe('KTT_1003');

      // 缺少 Idempotency-Key 的写请求被拒
      const noKey = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie },
        payload: { value: 'budget', expectedUpdatedAt: corrected.json().data.memory.updatedAt },
      });
      expect(noKey.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('DELETE 幂等：重复删除仍返回 deleted；跨访客删除 1003', async () => {
    const { app, identity } = await newServer();
    try {
      const visitorId = await newVisitor();
      const other = await newVisitor();
      const cookie = cookieFor(visitorId, identity.visitorCookieSecret);
      const otherCookie = cookieFor(other, identity.visitorCookieSecret);
      const fact = await service.recordFact({
        visitorId,
        factKey: 'hotel_preference',
        value: { parkingRequired: true },
        sourceType: 'preferences_api',
        confidence: 0.8,
      });

      const deleted = await app.inject({
        method: 'DELETE',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie, 'idempotency-key': 'it29-del-' + randomUUID() },
      });
      expect(deleted.statusCode).toBe(200);
      expect(deleted.json().data).toEqual({ id: fact.id, status: 'deleted' });

      const again = await app.inject({
        method: 'DELETE',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie, 'idempotency-key': 'it29-del2-' + randomUUID() },
      });
      expect(again.statusCode).toBe(200);
      expect(again.json().data.status).toBe('deleted');

      const crossed = await app.inject({
        method: 'DELETE',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie: otherCookie, 'idempotency-key': 'it29-delcross-' + randomUUID() },
      });
      expect(crossed.statusCode).toBe(404);
      expect(crossed.json().error.code).toBe('KTT_1003');
    } finally {
      await app.close();
    }
  });

  it('撤回同意：检索零命中 + 事实值清空 + 摘要删除 + 审计留痕', async () => {
    const { app, identity } = await newServer();
    try {
      const visitorId = await newVisitor();
      const cookie = cookieFor(visitorId, identity.visitorCookieSecret);
      await repositories.visitors.setProfileConsent(visitorId, true, new Date());
      await service.recordFact({
        visitorId,
        factKey: 'route',
        value: '霍尔果斯 -> 阿拉木图',
        sourceType: 'preferences_api',
        confidence: 0.9,
      });
      await service.recordFact({
        visitorId,
        factKey: 'shopping_preference',
        value: '电子产品',
        sourceType: 'completed_order',
        confidence: 0.85,
      });

      const before = await app.inject({ method: 'GET', url: '/api/v1/me/memories', headers: { cookie } });
      expect(before.json().data.items).toHaveLength(2);

      // 撤回同意（阶段 2 清理入口）
      const revoked = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/preferences',
        headers: { cookie },
        payload: { profileConsent: false },
      });
      expect(revoked.statusCode).toBe(200);
      expect(revoked.json().data.preferences.profileConsent).toBe(false);

      // 检索零命中
      const after = await app.inject({ method: 'GET', url: '/api/v1/me/memories', headers: { cookie } });
      expect(after.statusCode).toBe(200);
      expect(after.json().data.items).toEqual([]);

      // 事实值被清空（软删除分支，保持 DDL 不变量）
      const rows = await context.pool.query<{ status: string; fact_value: unknown; deleted_at: Date | null }>(
        'SELECT status, fact_value, deleted_at FROM profile_memory_facts WHERE visitor_id = $1',
        [visitorId],
      );
      expect(rows.rows.length).toBeGreaterThanOrEqual(2);
      for (const row of rows.rows) {
        expect(row.status).toBe('deleted');
        expect(row.fact_value).toBeNull();
        expect(row.deleted_at).not.toBeNull();
      }

      // 审计留痕（不可变）
      const audits = await context.pool.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM audit_logs WHERE resource_id = $1 AND action = 'profile.memory.revoked'",
        [visitorId],
      );
      expect(Number(audits.rows[0]?.n ?? '0')).toBeGreaterThanOrEqual(1);
    } finally {
      await app.close();
    }
  });
});

describe('撤回清理：摘要删除可观测（注入替身）', () => {
  it('revokeCleanup 调用摘要清理端口并写审计', async () => {
    const visitorId = await newVisitor();
    const cleaned: string[] = [];
    const audits: string[] = [];
    const scoped = new ProfileMemoryService({
      facts: repositories.profileMemoryFacts,
      summaries: {
        async deleteAllForVisitor(input) {
          cleaned.push(input.visitorId);
          return 1;
        },
      },
      audit: {
        async append(entry) {
          audits.push(entry.action);
        },
      },
    });
    await scoped.recordFact({
      visitorId,
      factKey: 'dining_preference',
      value: '清真',
      sourceType: 'preferences_api',
      confidence: 0.9,
    });
    const result = await scoped.revokeCleanup({ visitorId, requestId: randomUUID(), ipHash: 'a'.repeat(64) });
    expect(result.factsCleared).toBe(1);
    expect(result.summariesDeleted).toBe(1);
    expect(cleaned).toEqual([visitorId]);
    expect(audits).toEqual(['profile.memory.revoked']);
  });
});

describe('DDL CHECK 约束生效（§6 第 643–687 行）', () => {
  it('status=deleted 必须清空 fact_value / status 非 deleted 必须保留哈希 / confidence 越界', async () => {
    const visitorId = await newVisitor();
    const probe = async (sql: string, values: unknown[]): Promise<string> => {
      try {
        await context.pool.query(sql, values);
        return 'NO_ERROR';
      } catch (error) {
        return (error as { code?: string }).code ?? 'UNKNOWN';
      }
    };

    const deletedWithValue = await probe(
      `INSERT INTO profile_memory_facts
        (visitor_id, fact_key, fact_value, normalized_hash, source_type, confidence, status, observed_at, deleted_at)
        VALUES ($1, 'route', '"x"'::jsonb, repeat('a', 64), 'preferences_api', 0.5, 'deleted', now(), now())`,
      [visitorId],
    );
    expect(deletedWithValue).toBe('23514');

    const activeWithoutHash = await probe(
      `INSERT INTO profile_memory_facts
        (visitor_id, fact_key, fact_value, source_type, confidence, status, observed_at)
        VALUES ($1, 'route', '"x"'::jsonb, 'preferences_api', 0.5, 'active', now())`,
      [visitorId],
    );
    expect(activeWithoutHash).toBe('23514');

    const explicitWithoutMessage = await probe(
      `INSERT INTO profile_memory_facts
        (visitor_id, fact_key, fact_value, normalized_hash, source_type, confidence, status, observed_at)
        VALUES ($1, 'route', '"x"'::jsonb, repeat('b', 64), 'explicit_message', 0.5, 'active', now())`,
      [visitorId],
    );
    expect(explicitWithoutMessage).toBe('23514');

    const badConfidence = await probe(
      `INSERT INTO profile_memory_facts
        (visitor_id, fact_key, fact_value, normalized_hash, source_type, confidence, status, observed_at)
        VALUES ($1, 'route', '"x"'::jsonb, repeat('c', 64), 'preferences_api', 1.5, 'active', now())`,
      [visitorId],
    );
    expect(badConfidence).toBe('23514');

    const badFactKey = await probe(
      `INSERT INTO profile_memory_facts
        (visitor_id, fact_key, fact_value, normalized_hash, source_type, confidence, status, observed_at)
        VALUES ($1, 'unknown_key', '"x"'::jsonb, repeat('d', 64), 'preferences_api', 0.5, 'active', now())`,
      [visitorId],
    );
    expect(badFactKey).toBe('23514');
  });

  it('唯一索引拒绝同访客同键同值的重复候选/生效事实', async () => {
    const visitorId = await newVisitor();
    await service.recordFact({
      visitorId,
      factKey: 'communication_preference',
      value: 'kk-KZ',
      sourceType: 'behavior_inference',
      confidence: 0.4,
    });
    let code = 'NO_ERROR';
    try {
      await context.pool.query(
        `INSERT INTO profile_memory_facts
          (visitor_id, fact_key, fact_value, normalized_hash, source_type, confidence, status, observed_at)
          SELECT visitor_id, fact_key, fact_value, normalized_hash, source_type, confidence, 'candidate', now()
          FROM profile_memory_facts WHERE visitor_id = $1`,
        [visitorId],
      );
    } catch (error) {
      code = (error as { code?: string }).code ?? 'UNKNOWN';
    }
    expect(code).toBe('23505');
  });
});

describe('治理留痕：纠正与删除必须写审计', () => {
  it('PATCH 写入 profile.memory.corrected；DELETE 写入 profile.memory.deleted', async () => {
    const { app, identity } = await newServer();
    let factId: string | null = null;
    try {
      const visitorId = await newVisitor();
      await repositories.visitors.setProfileConsent(visitorId, true, new Date());
      const cookie = cookieFor(visitorId, identity.visitorCookieSecret);
      const fact = await service.recordFact({
        visitorId,
        factKey: 'price_band',
        value: 'mid',
        sourceType: 'preferences_api',
        confidence: 0.9,
      });
      factId = fact.id;

      const corrected = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie, 'idempotency-key': 'audit-correct-' + fact.id },
        payload: { value: 'premium', locale: 'ru-RU', expectedUpdatedAt: fact.updatedAt },
      });
      expect(corrected.statusCode).toBe(200);

      const deleted = await app.inject({
        method: 'DELETE',
        url: '/api/v1/me/memories/' + fact.id,
        headers: { cookie, 'idempotency-key': 'audit-delete-' + fact.id },
      });
      expect(deleted.statusCode).toBe(200);

      const rows = await context.pool.query<{
        action: string;
        request_id: string | null;
        ip_hash: string | null;
      }>(
        'SELECT action, request_id, ip_hash FROM audit_logs WHERE resource_id = $1 ORDER BY created_at',
        [fact.id],
      );
      const actions = rows.rows.map((row) => row.action);
      expect(actions).toContain('profile.memory.corrected');
      expect(actions).toContain('profile.memory.deleted');
      // 透传校验：纠正/删除的审计必须带请求 ID 与 IP 哈希（不再写 null）。
      for (const row of rows.rows) {
        expect(row.request_id).toBeTruthy();
        expect(row.ip_hash).toBeTruthy();
      }
    } finally {
      if (factId) await context.pool.query('DELETE FROM audit_logs WHERE resource_id = $1', [factId]);
      await app.close();
    }
  });
});
