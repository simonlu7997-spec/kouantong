/**
 * 集成测试：反向代理下的客户端 IP、限流隔离与 Secure Cookie 语义（审查 P1-11）。
 *
 * 需要真实 PostgreSQL（docker compose up -d postgres）。使用 buildServer + app.inject 模拟：
 *  - 回环来源（127.0.0.1）= 本机可信代理 hop（cloudflared -> H5 serve -> API）；
 *  - 非回环来源 = 直连客户端，其 X-Forwarded-* 必须被忽略。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createRuntime } from '../../apps/api/src/index.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';

// 打开限流（默认 NODE_ENV=test 时关闭），并把窗口内上限压到 3 便于验证隔离。
process.env.KTT_RATE_LIMIT = 'on';
const env = loadProjectEnv({ NODE_ENV: 'test', RATE_LIMIT_MAX: '3', RATE_LIMIT_WINDOW_MS: '60000' });
const runtime = createRuntime(env);
let app: Awaited<ReturnType<typeof buildServer>>;
let seen: { ip: string; protocol: string } | null = null;

beforeAll(async () => {
  app = await buildServer({ env, context: runtime.context, identity: runtime.identity });
  // 捕获 trustProxy 解析结果，供断言（onRequest 最后注册，在鉴权/限流之后执行）。
  app.addHook('onRequest', async (request) => {
    seen = { ip: request.ip, protocol: request.protocol };
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

const injectGet = (headers: Record<string, string>, remoteAddress: string) =>
  app.inject({ method: 'GET', url: '/health/live', headers, remoteAddress });

const injectAnonymous = (headers: Record<string, string>, remoteAddress: string) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/sessions/anonymous',
    headers,
    remoteAddress,
    payload: { locale: 'ru-RU', channel: 'h5' },
  });

describe('trustProxy 解析（P1-11）', () => {
  it('可信来源（回环代理）传入的 XFF 解析为真实客户端 IP', async () => {
    const response = await injectGet({ 'x-forwarded-for': '203.0.113.7' }, '127.0.0.1');
    expect(response.statusCode).toBe(200);
    expect(seen?.ip).toBe('203.0.113.7');
  });

  it('本机直连（无 XFF）解析为回环地址且不报错', async () => {
    const response = await injectGet({}, '127.0.0.1');
    expect(response.statusCode).toBe(200);
    expect(seen?.ip).toMatch(/127\.0\.0\.1/);
  });

  it('非信任来源伪造的 XFF 被忽略，取真实对端地址', async () => {
    const response = await injectGet({ 'x-forwarded-for': '1.2.3.4' }, '198.51.100.9');
    expect(response.statusCode).toBe(200);
    expect(seen?.ip).toBe('198.51.100.9');
  });

  it('多跳 XFF 取最后一个不可信跳', async () => {
    const response = await injectGet({ 'x-forwarded-for': '203.0.113.7, 10.0.0.5' }, '127.0.0.1');
    expect(response.statusCode).toBe(200);
    expect(seen?.ip).toBe('10.0.0.5');
  });
});

describe('Secure Cookie 语义（P1-11）', () => {
  it('HTTPS 终止（可信 XFP=https）时 kt_vid 带 Secure，保留 HttpOnly/SameSite', async () => {
    const response = await injectAnonymous({ 'x-forwarded-for': '198.51.100.31', 'x-forwarded-proto': 'https' }, '127.0.0.1');
    expect(response.statusCode).toBe(200);
    const cookie = String(response.headers['set-cookie']);
    expect(cookie).toMatch(/^kt_vid=/);
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
  });

  it('本机明文 HTTP（无 XFP）时不追加 Secure', async () => {
    const response = await injectAnonymous({ 'x-forwarded-for': '198.51.100.32' }, '127.0.0.1');
    expect(response.statusCode).toBe(200);
    const cookie = String(response.headers['set-cookie']);
    expect(cookie).toMatch(/^kt_vid=/);
    expect(cookie).not.toContain('Secure');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
  });

  it('非信任来源伪造 XFP=https 不生效（Cookie 无 Secure）', async () => {
    const response = await injectAnonymous({ 'x-forwarded-proto': 'https' }, '198.51.100.50');
    expect(response.statusCode).toBe(200);
    expect(String(response.headers['set-cookie'])).not.toContain('Secure');
  });
});

describe('限流按真实客户端 IP 隔离（P1-11）', () => {
  it('不同客户端独立计数桶；单 IP 超限返回 KTT_1100', async () => {
    const clientA = '198.51.100.41';
    const clientB = '198.51.100.42';
    const hit = (ip: string) => injectGet({ 'x-forwarded-for': ip }, '127.0.0.1');

    const a1 = await hit(clientA);
    const a2 = await hit(clientA);
    const a3 = await hit(clientA);
    expect([a1.statusCode, a2.statusCode, a3.statusCode]).toEqual([200, 200, 200]);

    const a4 = await hit(clientA);
    expect(a4.statusCode).toBe(429);
    expect(a4.json().error.code).toBe('KTT_1100');

    // B 不受 A 的计数影响（隔离）。
    const b1 = await hit(clientB);
    expect(b1.statusCode).toBe(200);

    const a5 = await hit(clientA);
    expect(a5.statusCode).toBe(429);
  });

  it('伪造 XFF 无法为同一真实对端换桶（非信任来源）', async () => {
    // 对端固定为 198.51.100.60（非信任），一次改用不同伪造 XFF，仍应共用同一真实桶。
    const spoof = (xff: string) => injectGet({ 'x-forwarded-for': xff }, '198.51.100.60');
    const r1 = await spoof('1.1.1.1');
    const r2 = await spoof('2.2.2.2');
    const r3 = await spoof('3.3.3.3');
    const r4 = await spoof('4.4.4.4');
    expect([r1.statusCode, r2.statusCode, r3.statusCode]).toEqual([200, 200, 200]);
    expect(r4.statusCode).toBe(429);
  });
});
