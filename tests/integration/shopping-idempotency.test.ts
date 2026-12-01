/**
 * 集成测试：代搜请求创建的幂等语义（Phase 2）。
 *
 * 断言：
 *  - 同一 Idempotency-Key + 同一请求体连续 20 次 → 只创建 1 条 shopping_request，且返回同一 requestId；
 *  - 同一 Key + 不同请求体 → KTT_1004（幂等键冲突），且不新增记录。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, type DbContext } from '../../packages/db/src/index.ts';
import { createRepositories } from '../../packages/db/src/index.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
const createdVisitors: string[] = [];

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-shopping-idem' });
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (createdVisitors.length > 0) {
    await context.pool.query('DELETE FROM shopping_requests WHERE visitor_id = ANY($1::uuid[])', [createdVisitors]);
    await context.pool.query('DELETE FROM conversations WHERE visitor_id = ANY($1::uuid[])', [createdVisitors]);
    await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [createdVisitors]);
  }
  await context.close();
});

describe('代搜请求幂等', () => {
  it('同 key 同 body 连续 20 次只创建 1 条；同 key 不同 body 冲突', async () => {
    const appContext = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-shopping-idem-app' });
    const appRepositories = createRepositories(appContext.db);
    const app = await buildServer({
      env,
      context: appContext,
      identity: buildIdentityUseCases({ env, repositories: appRepositories }),
    });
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

      const key = randomUUID();
      const payload = { locale: 'zh-CN', originalText: '雪地靴 36 码' };
      const requestIds = new Set<string>();
      for (let i = 0; i < 20; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/shopping/requests',
          headers: { cookie, 'idempotency-key': key },
          payload,
        });
        expect(res.statusCode).toBe(200);
        requestIds.add(res.json().data.requestId as string);
      }
      // 20 次调用只应得到同一个 requestId。
      expect(requestIds.size).toBe(1);

      const count = await context.pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM shopping_requests WHERE visitor_id = $1',
        [visitorId],
      );
      expect(count.rows[0]!.n).toBe(1);

      // 同 key + 不同 body → 幂等冲突，且不新增记录。
      const conflict = await app.inject({
        method: 'POST',
        url: '/api/v1/shopping/requests',
        headers: { cookie, 'idempotency-key': key },
        payload: { locale: 'zh-CN', originalText: '完全不同的描述' },
      });
      expect(conflict.statusCode).not.toBe(200);
      expect(conflict.json().error?.code).toBe('KTT_1004');

      const after = await context.pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM shopping_requests WHERE visitor_id = $1',
        [visitorId],
      );
      expect(after.rows[0]!.n).toBe(1);
    } finally {
      await app.close();
    }
  }, 60_000);
});
