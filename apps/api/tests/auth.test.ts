import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRepositories } from '@ktt/db';
import { hashPassword, verifyPassword } from '@ktt/domain-identity';
import { buildServer } from '../src/bootstrap/server.ts';
import { createRuntime } from '../src/index.ts';
import { testEnv } from './test-env.ts';

const env = testEnv();
const runtime = createRuntime(env);
const repositories = createRepositories(runtime.context.db);

/**
 * 本测试自给自足（hermetic）：不依赖外部 seed。
 * 与 packages/db/seeds/seed.ts 相同的建号方式（@ktt/db 仓储 + @ktt/domain-identity hashPassword）。
 * 若账号已存在但口令不匹配（例如上次 seed 使用了别的 KTT_SEED_PASSWORD），原地重置为测试口令。
 */
const STAFF = { username: 'hotel-demo-admin', password: 'DevStaff!2026' } as const;
let createdStaffId: string | null = null;

async function ensureStaffAccount(): Promise<void> {
  const existing = await repositories.staffUsers.findByUsername(STAFF.username);
  if (!existing) {
    const created = await repositories.staffUsers.create({
      username: STAFF.username,
      passwordHash: hashPassword(STAFF.password),
      role: 'merchant_admin',
      displayName: '示范宾馆管理员',
      merchantId: null,
    });
    createdStaffId = created.id;
    return;
  }
  if (!verifyPassword(STAFF.password, existing.passwordHash)) {
    await repositories.staffUsers.updatePasswordHash(existing.id, hashPassword(STAFF.password), new Date());
  }
}

let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  await ensureStaffAccount();
  app = await buildServer({ env, context: runtime.context, identity: runtime.identity });
  await app.ready();
});

afterAll(async () => {
  if (createdStaffId) {
    // 仅清理本次测试自建的账号，避免动到开发者此前的 seed 数据（必须在 app.close() 释放连接池之前）。
    await runtime.context.pool.query('DELETE FROM staff_refresh_tokens WHERE staff_user_id = $1', [createdStaffId]);
    await runtime.context.pool.query('DELETE FROM audit_logs WHERE actor_id = $1', [createdStaffId]);
    await runtime.context.pool.query('DELETE FROM staff_users WHERE id = $1', [createdStaffId]);
  }
  await app.close();
});

function cookieOf(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value).split(';')[0] ?? '';
}

describe('身份路由（传输层）', () => {
  it('POST /sessions/anonymous 建立会话并下发 kt_vid', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'ru-RU', channel: 'h5' },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.data.visitorId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.data.locale).toBe('ru-RU');
    expect(body.data.profileConsentRequired).toBe(true);
    expect(cookieOf(response)).toMatch(/^kt_vid=/);
  });

  it('重复携带同一 Cookie 返回原会话（天然幂等）', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'zh-CN', channel: 'h5' },
    });
    const cookie = cookieOf(first);
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'zh-CN', channel: 'h5' },
      headers: { cookie },
    });
    expect(second.json().data.visitorId).toBe(first.json().data.visitorId);
  });

  it('请求体 existingVisitorId 被忽略：不得冒用他人身份（P1-4）', async () => {
    const victim = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'zh-CN', channel: 'h5' },
    });
    const victimId = victim.json().data.visitorId as string;
    // 攻击者不带任何 Cookie，只在请求体里指定受害者 UUID。
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'zh-CN', channel: 'h5', existingVisitorId: victimId },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.visitorId).not.toBe(victimId);
    expect(response.json().data.visitorId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('把他人的 visitorId 作为裸 kt_vid Cookie → 视为无会话，重新签发（P1-4）', async () => {
    const victim = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'ru-RU', channel: 'h5' },
    });
    const victimId = victim.json().data.visitorId as string;
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'ru-RU', channel: 'h5' },
      headers: { cookie: 'kt_vid=' + victimId },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.visitorId).not.toBe(victimId);
  });

  it('篡改签名的 kt_vid → 视为无会话，重新签发（P1-4）', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'kk-KZ', channel: 'h5' },
    });
    const signed = cookieOf(first);
    expect(signed.startsWith('kt_vid=v1.')).toBe(true);
    const tampered = signed.slice(0, -1) + (signed.endsWith('A') ? 'B' : 'A');
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'kk-KZ', channel: 'h5' },
      headers: { cookie: tampered },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().data.visitorId).not.toBe(first.json().data.visitorId);
  });

  it('有效签名 kt_vid Cookie → 幂等返回同一 visitorId（P1-4 正例）', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'zh-CN', channel: 'h5' },
    });
    const visitorId = first.json().data.visitorId as string;
    const signed = cookieOf(first);
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'zh-CN', channel: 'h5' },
      headers: { cookie: signed },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().data.visitorId).toBe(visitorId);
  });

  it('PATCH /me/preferences 无 Cookie 返回 KTT_1001', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/v1/me/preferences',
      payload: { profileConsent: true },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('KTT_1001');
  });

  it('PATCH /me/preferences 记录同意时间戳', async () => {
    const session = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'kk-KZ', channel: 'h5' },
    });
    const cookie = cookieOf(session);
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/v1/me/preferences',
      headers: { cookie },
      payload: { profileConsent: true, routeText: '霍尔果斯 -> 阿拉木图', priceBand: 'mid' },
    });
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.preferences.profileConsent).toBe(true);
    expect(data.preferences.priceBand).toBe('mid');
  });

  it('POST /staff/auth/login 与 /me/session 的员工令牌', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/staff/auth/login',
      payload: { username: STAFF.username, password: STAFF.password },
    });
    expect(login.statusCode).toBe(200);
    const token = login.json().data.accessToken as string;
    expect(cookieOf(login)).toMatch(/^kt_refresh=/);

    const session = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions/anonymous',
      payload: { locale: 'zh-CN', channel: 'h5' },
    });
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/me/session',
      headers: { cookie: cookieOf(session), authorization: 'Bearer ' + token },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.actor.role).toBe('merchant_admin');
  });

  it('错误密码返回 KTT_1001 且不泄漏细节', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/staff/auth/login',
      payload: { username: STAFF.username, password: 'wrong-password-1' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('KTT_1001');
    expect(JSON.stringify(response.json())).not.toContain('wrong-password-1');
  });
});
