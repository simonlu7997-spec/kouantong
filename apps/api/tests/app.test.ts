import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../src/bootstrap/server.ts';
import { createRuntime } from '../src/index.ts';
import { testEnv } from './test-env.ts';

const env = testEnv();
const runtime = createRuntime(env);
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  app = await buildServer({ env, context: runtime.context, identity: runtime.identity, startedAt: new Date() });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('API 基座', () => {
  it('每个响应都带 x-request-id 与统一成功包', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/live' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-request-id']).toBeTruthy();
    const body = response.json();
    expect(body.data).toEqual({ status: 'ok' });
    expect(body.meta.requestId).toBe(response.headers['x-request-id']);
  });

  it('回显调用方传入的 requestId（便于链路追踪）', async () => {
    const requestId = '11111111-2222-4333-8444-555555555555';
    const response = await app.inject({ method: 'GET', url: '/health/live', headers: { 'x-request-id': requestId } });
    expect(response.json().meta.requestId).toBe(requestId);
  });

  it('/health/ready 报告 database/migrations/pgvector/worker，且 worker 未运行时不得冒充 ready', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    const body = response.json().data;
    expect(body.database).toBe('ok');
    expect(body.migrations).toBe('ok');
    expect(body.pgvector).toBe('ok');
    // 未注入/未启动心跳：worker 既非 ok，整体必须 503（不再用 unknown 冒充可用）。
    expect(body.worker).not.toBe('ok');
    expect(body.workerLastTickAt).toBeNull();
    expect(response.statusCode).toBe(503);
  });

  it('未知路径返回 KTT_1003 错误包', async () => {
    const response = await app.inject({ method: 'GET', url: '/nope' });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('KTT_1003');
  });

  it('schema 校验失败返回 KTT_1000', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'de-DE', channel: 'h5' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('KTT_1000');
  });

  it('/metrics 输出 Prometheus 文本格式', async () => {
    const response = await app.inject({ method: 'GET', url: '/metrics' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('kouantong_uptime_seconds');
  });
});
