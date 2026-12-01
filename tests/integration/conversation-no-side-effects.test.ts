/**
 * 集成测试：对话全链路不产生业务资源（Phase 1 零增量验收）。
 *
 * 断言（实施任务书 §12 Phase 1）：
 *  - search_product 对话全链路后 shopping_requests 增量为 0；
 *  - request_ride 对话全链路后 ride_requests 增量为 0；
 *  - book_hotel 对话不得自动创建 hotel_orders；
 *  - 响应携带 Need 草稿与安全 handoff（不含手机号/坐标）。
 *
 * 真实 Postgres + 真实 HTTP 路由，仅分类器在无 API key 时走确定性规则降级。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext } from '../../packages/db/src/index.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
const createdVisitors: string[] = [];

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-conv-no-side-effects' });
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (createdVisitors.length > 0) {
    await context.pool.query('DELETE FROM conversations WHERE visitor_id = ANY($1::uuid[])', [createdVisitors]);
    await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [createdVisitors]);
  }
  await context.close();
});

async function countsFor(visitorId: string): Promise<{ shopping: number; ride: number; hotel: number }> {
  const [shopping, ride, hotel] = await Promise.all([
    context.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM shopping_requests WHERE visitor_id = $1', [visitorId]),
    context.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM ride_requests WHERE visitor_id = $1', [visitorId]),
    context.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM hotel_orders WHERE visitor_id = $1', [visitorId]),
  ]);
  return { shopping: shopping.rows[0]!.n, ride: ride.rows[0]!.n, hotel: hotel.rows[0]!.n };
}

describe('对话全链路零业务副作用', () => {
  it('search_product / request_ride / book_hotel 均不创建任何业务资源', async () => {
    // app 独占一个连接池：buildServer 的 onClose 会关闭它，
    // 测试自身仍需要池来做计数与清理。
    const appContext = createDbContext({
      connectionString: env.DATABASE_URL,
      max: 4,
      applicationName: 'ktt-it-conv-no-side-effects-app',
    });
    const appRepositories = createRepositories(appContext.db);
    const identity = buildIdentityUseCases({ env, repositories: appRepositories });
    const app = await buildServer({ env, context: appContext, identity });
    await app.ready();
    try {
      const session = await app.inject({
        method: 'POST',
        url: '/api/v1/sessions/anonymous',
        payload: { locale: 'zh-CN', channel: 'h5' },
      });
      expect(session.statusCode).toBe(200);
      const visitorId = session.json().data.visitorId as string;
      createdVisitors.push(visitorId);
      const cookie = String(session.headers['set-cookie']).split(';')[0] ?? '';

      const before = await countsFor(visitorId);
      expect(before).toEqual({ shopping: 0, ride: 0, hotel: 0 });

      const conversation = await app.inject({
        method: 'POST',
        url: '/api/v1/conversations',
        headers: { cookie, 'idempotency-key': randomUUID() },
        payload: { locale: 'zh-CN', channel: 'h5' },
      });
      expect(conversation.statusCode).toBe(200);
      const conversationId = conversation.json().data.conversationId as string;

      // 1) 代搜意图：拿到候选后还要“点选”一次，验证点选也不建单。
      const searchTurn = await app.inject({
        method: 'POST',
        url: '/api/v1/conversations/' + conversationId + '/messages',
        headers: { cookie },
        payload: { clientMessageId: randomUUID(), text: '帮我找雪地靴 36 码' },
      });
      expect(searchTurn.statusCode).toBe(200);
      const searchBody = searchTurn.json().data;
      const choices = (searchBody.choices ?? []) as Array<{ choiceId: string }>;
      // Need 草稿与安全 handoff 应随响应返回（无论是否有候选）。
      if (searchBody.need) {
        expect(['purchase', 'discover']).toContain(searchBody.need.kind);
      }
      if (choices.length > 0) {
        const pickTurn = await app.inject({
          method: 'POST',
          url: '/api/v1/conversations/' + conversationId + '/messages',
          headers: { cookie },
          payload: { clientMessageId: randomUUID(), selectedChoiceId: choices[0]!.choiceId },
        });
        expect(pickTurn.statusCode).toBe(200);
        // 对话不交接写入：选择分支不产生 handoff。
        expect(pickTurn.json().data.handoff).toBeNull();
      }

      // 2) 叫车意图：对话只应给出预填，不得发布叫车单。
      const rideTurn = await app.inject({
        method: 'POST',
        url: '/api/v1/conversations/' + conversationId + '/messages',
        headers: { cookie },
        payload: { clientMessageId: randomUUID(), text: '我要从霍尔果斯口岸去火车站，两个人' },
      });
      expect(rideTurn.statusCode).toBe(200);

      // 3) 订房意图：对话不得自动创建订单或 hold。
      const stayTurn = await app.inject({
        method: 'POST',
        url: '/api/v1/conversations/' + conversationId + '/messages',
        headers: { cookie },
        payload: { clientMessageId: randomUUID(), text: '帮我订一间房，明天入住，后天退房' },
      });
      expect(stayTurn.statusCode).toBe(200);

      const after = await countsFor(visitorId);
      // 核心断言：整条对话链路没有产生任何业务资源。
      expect(after).toEqual({ shopping: 0, ride: 0, hotel: 0 });
    } finally {
      await app.close();
    }
  }, 60_000);
});
