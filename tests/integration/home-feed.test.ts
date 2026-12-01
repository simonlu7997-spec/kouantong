/**
 * 集成测试：GET /home 首页聚合（ARCH_SPEC_redesign_v2 §5.1.1 / §7.17）
 *
 * 覆盖：
 *  - 匿名访客会话可读；未带坐标时 location.source=default、距离基准为口岸（basis=port）；
 *  - 带坐标时 source=authorized_location、basis=user（坐标参数以字符串传入，必须 coerce）；
 *  - nearby 只含吃住类目、至多 6 条，且不含手机号/取货码/精确坐标等敏感字段；
 *  - 15 秒进程缓存在窗口内命中（generatedAt 不变）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
let repositories: Repositories;
let app: Awaited<ReturnType<typeof buildServer>>;

const NEARBY_PREFIXES = ['food', 'lodging', 'leisure'];

async function anonymousCookie(): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/sessions/anonymous',
    payload: { locale: 'zh-CN', channel: 'h5' },
  });
  expect(response.statusCode).toBe(200);
  return String(response.headers['set-cookie']).split(';')[0] ?? '';
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 8, applicationName: 'ktt-it-home-feed' });
  repositories = createRepositories(context.db);
  await context.pool.query('SELECT 1');
  app = await buildServer({ env, context, identity: buildIdentityUseCases({ env, repositories }) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await context.close();
});

describe('GET /home', () => {
  it('未授权定位时以口岸为基准，且不返回敏感字段', async () => {
    const cookie = await anonymousCookie();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/home?locale=zh-CN',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const data = response.json().data as {
      location: { source: string };
      nearby: Array<Record<string, unknown>>;
    };
    expect(data.location.source).toBe('default');
    expect(data.nearby.length).toBeLessThanOrEqual(6);
    for (const item of data.nearby) {
      const code = String(item.categoryCode);
      expect(NEARBY_PREFIXES.some((prefix) => code === prefix || code.startsWith(prefix + '.'))).toBe(true);
      expect(['port', 'unknown']).toContain(String(item.distanceBasis));
      expect(item).not.toHaveProperty('contactPhone');
      expect(item).not.toHaveProperty('pickupCode');
      expect(item).not.toHaveProperty('latitude');
      expect(item).not.toHaveProperty('longitude');
    }
  });

  it('带坐标时切换为授权位置语义（字符串坐标需被接受）', async () => {
    const cookie = await anonymousCookie();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/home?locale=zh-CN&longitude=80.4146&latitude=44.2184',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const data = response.json().data as {
      location: { source: string };
      nearby: Array<Record<string, unknown>>;
    };
    expect(data.location.source).toBe('authorized_location');
    for (const item of data.nearby) {
      if (item.distanceMeters === undefined) continue;
      expect(item.distanceBasis).toBe('user');
    }
  });

  it('15 秒缓存窗口内返回同一快照', async () => {
    const cookie = await anonymousCookie();
    const first = await app.inject({ method: 'GET', url: '/api/v1/home?locale=zh-CN', headers: { cookie } });
    const second = await app.inject({ method: 'GET', url: '/api/v1/home?locale=zh-CN', headers: { cookie } });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json().data.generatedAt).toBe(first.json().data.generatedAt);
  });

  it('缺少访客身份时拒绝（KTT_1001）', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/home?locale=zh-CN' });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('KTT_1001');
  });
});
