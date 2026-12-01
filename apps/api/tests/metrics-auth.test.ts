/**
 * P2-1：/metrics 必须有访问控制（独立 token 或仅 loopback 直连），
 * 未授权返回 401；关闭指标时返回 404。
 */
import type { FastifyRequest } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '@ktt/config';

import { buildServer } from '../src/bootstrap/server.ts';
import { createRuntime } from '../src/index.ts';
import { isMetricsAuthorized } from '../src/routes/health.ts';
import { testEnv } from './test-env.ts';

const TOKEN = 'metrics-test-token-0123456789';
const BEARER = 'Bearer';
const authHeader = (value: string): string => BEARER + ' ' + value;

function fakeRequest(remoteAddress: string, authorization?: string): FastifyRequest {
  return {
    headers: authorization ? { authorization } : {},
    socket: { remoteAddress },
  } as unknown as FastifyRequest;
}

describe('isMetricsAuthorized 纯函数（P2-1）', () => {
  it('配置 token 时只接受匹配的 Bearer', () => {
    expect(isMetricsAuthorized(fakeRequest('127.0.0.1', authHeader(TOKEN)), TOKEN)).toBe(true);
    expect(isMetricsAuthorized(fakeRequest('127.0.0.1'), TOKEN)).toBe(false);
    expect(isMetricsAuthorized(fakeRequest('127.0.0.1', authHeader(TOKEN + '-wrong')), TOKEN)).toBe(false);
    expect(isMetricsAuthorized(fakeRequest('127.0.0.1', 'Basic ' + TOKEN), TOKEN)).toBe(false);
  });

  it('未配置 token 时只放行 loopback', () => {
    expect(isMetricsAuthorized(fakeRequest('127.0.0.1'))).toBe(true);
    expect(isMetricsAuthorized(fakeRequest('::1'))).toBe(true);
    expect(isMetricsAuthorized(fakeRequest('::ffff:127.0.0.1'))).toBe(true);
    expect(isMetricsAuthorized(fakeRequest('203.0.113.7'))).toBe(false);
  });
});

async function buildTestApp(env: ReturnType<typeof testEnv>) {
  const runtime = createRuntime(env);
  const app = await buildServer({
    env,
    context: runtime.context,
    identity: runtime.identity,
    startedAt: new Date(),
  });
  await app.ready();
  return app;
}

describe('/metrics 集成访问控制（未配置 token）（P2-1）', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    app = await buildTestApp(testEnv());
  });

  afterAll(async () => {
    await app.close();
  });

  it('loopback 抓取返回 200', async () => {
    const response = await app.inject({ method: 'GET', url: '/metrics' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('kouantong_uptime_seconds');
  });

  it('非 loopback 来源返回 401', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/metrics',
      remoteAddress: '203.0.113.7',
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('KTT_1001');
  });
});

describe('/metrics 配置独立 token 后（P2-1）', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    app = await buildTestApp(loadProjectEnv({ NODE_ENV: 'test', METRICS_TOKEN: TOKEN }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('即使来自 loopback，无 token 也 401', async () => {
    const response = await app.inject({ method: 'GET', url: '/metrics' });
    expect(response.statusCode).toBe(401);
  });

  it('携带正确 Bearer token 返回 200', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: authHeader(TOKEN) },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('kouantong_uptime_seconds');
  });

  it('携带错误 token 返回 401', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: authHeader(TOKEN + '-wrong') },
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('/metrics 关闭指标（P2-1）', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    app = await buildTestApp(loadProjectEnv({ NODE_ENV: 'test', METRICS_ENABLED: 'false' }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('返回 404（不泄露存在性）', async () => {
    const response = await app.inject({ method: 'GET', url: '/metrics' });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('KTT_1003');
  });
});
