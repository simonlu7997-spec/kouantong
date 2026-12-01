/**
 * 集成测试：员工刷新令牌的可用性、原子轮换与重放检测（审查 P1-3）。
 * 需要真实 PostgreSQL（docker compose up -d postgres）。经 buildServer + app.inject 走真实 HTTP 路由。
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createRuntime, type ApiRuntime } from '../../apps/api/src/index.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';
import { hashPassword } from '../../packages/domain-identity/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
const runtime: ApiRuntime = createRuntime(env);
let app: Awaited<ReturnType<typeof buildServer>>;
const createdStaffIds: string[] = [];

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function refreshCookieFrom(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie'];
  const values = Array.isArray(raw) ? raw : [raw];
  const cookie = values.map((value) => String(value)).find((value) => value.startsWith('kt_refresh='));
  if (!cookie) throw new Error('响应缺少 kt_refresh Cookie');
  return cookie.split(';')[0] ?? '';
}

function refreshCookieValue(cookieHeader: string): string {
  return cookieHeader.slice('kt_refresh='.length);
}

beforeAll(async () => {
  app = await buildServer({
    env,
    context: runtime.context,
    identity: runtime.identity,
    merchant: runtime.merchant,
    stay: runtime.stay,
    idempotency: runtime.repositories.idempotency,
  });
  await app.ready();
});

afterAll(async () => {
  if (createdStaffIds.length > 0) {
    await runtime.context.pool.query('DELETE FROM staff_refresh_tokens WHERE staff_user_id = ANY($1::uuid[])', [
      createdStaffIds,
    ]);
    await runtime.context.pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [createdStaffIds]);
    await runtime.context.pool.query('DELETE FROM staff_users WHERE id = ANY($1::uuid[])', [createdStaffIds]);
  }
  await app.close();
});

async function createStaff(): Promise<{ id: string; username: string; password: string }> {
  const username = 'it-rot-' + randomUUID().slice(0, 10);
  const password = 'ItRotate!2026';
  const created = await runtime.repositories.staffUsers.create({
    username,
    passwordHash: hashPassword(password),
    role: 'merchant_admin',
    displayName: '轮换测试账号',
    merchantId: null,
  });
  createdStaffIds.push(created.id);
  return { id: created.id, username, password };
}

async function login(username: string, password: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/staff/auth/login',
    payload: { username, password },
  });
  expect(response.statusCode).toBe(200);
  return { response, refreshCookie: refreshCookieFrom(response) };
}

function refreshRequest(cookie: string) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/staff/auth/refresh',
    headers: { cookie },
  });
}

describe('员工刷新令牌（P1-3，真实 PostgreSQL + HTTP 路由）', () => {
  it('仅凭 Refresh Cookie 刷新（access token 已过期/缺失也能换取新访问令牌）', async () => {
    const staff = await createStaff();
    const loginResult = await login(staff.username, staff.password);
    const original = loginResult.response.json().data.accessToken;

    // 不带 Authorization，模拟 access token 已过期
    const refreshed = await refreshRequest(loginResult.refreshCookie);
    expect(refreshed.statusCode).toBe(200);
    const data = refreshed.json().data;
    expect(typeof data.accessToken).toBe('string');
    expect(data.accessToken).not.toBe(original);
    expect(String(refreshed.headers['set-cookie'])).toContain('kt_refresh=');
  });

  it('并发刷新同一 Refresh Cookie：真实并发下仅一个成功', async () => {
    const staff = await createStaff();
    const { refreshCookie } = await login(staff.username, staff.password);
    const [a, b] = await Promise.all([refreshRequest(refreshCookie), refreshRequest(refreshCookie)]);
    const statuses = [a.statusCode, b.statusCode].sort((x, y) => x - y);
    expect(statuses).toEqual([200, 401]);
    const winner = a.statusCode === 200 ? a : b;
    const loser = a.statusCode === 200 ? b : a;
    expect(winner.json().data.accessToken).toBeTruthy();
    expect(loser.json().error.code).toBe('KTT_1001');
  });

  it('正常刷新后旧令牌立即失效（重放被拒）且审计留痕', async () => {
    const staff = await createStaff();
    const { refreshCookie } = await login(staff.username, staff.password);
    const first = await refreshRequest(refreshCookie);
    expect(first.statusCode).toBe(200);

    const replay = await refreshRequest(refreshCookie);
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('KTT_1001');

    const audits = await runtime.context.pool.query<{ action: string }>(
      'SELECT action FROM audit_logs WHERE actor_id = $1',
      [staff.id],
    );
    const actions = audits.rows.map((row) => row.action);
    expect(actions).toContain('staff.refresh');
    expect(
      actions.some(
        (action) => action === 'staff.refresh.concurrent_rejected' || action === 'staff.refresh.replay_detected',
      ),
    ).toBe(true);
  });

  it('已消费令牌超出宽限窗口后重放：判定为重放并吊销整族', async () => {
    const staff = await createStaff();
    const { refreshCookie } = await login(staff.username, staff.password);
    const first = await refreshRequest(refreshCookie);
    expect(first.statusCode).toBe(200);
    const issuedCookie = refreshCookieFrom(first);

    // 将旧令牌 revoked_at 回拨 1 小时，超出 5s 并发宽限窗口，模拟旧令牌重放
    await runtime.context.pool.query(
      "UPDATE staff_refresh_tokens SET revoked_at = now() - interval '1 hour' WHERE token_hash = $1",
      [sha256(refreshCookieValue(refreshCookie))],
    );

    const replay = await refreshRequest(refreshCookie);
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('KTT_1001');

    const audits = await runtime.context.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM audit_logs WHERE actor_id = $1 AND action = 'staff.refresh.replay_detected'",
      [staff.id],
    );
    expect(Number(audits.rows[0]?.count ?? '0')).toBeGreaterThanOrEqual(1);

    // 整族吊销：重放前签发的令牌也应失效
    const issued = await runtime.context.pool.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM staff_refresh_tokens WHERE token_hash = $1',
      [sha256(refreshCookieValue(issuedCookie))],
    );
    expect(issued.rows[0]?.revoked_at).not.toBeNull();
  });
});
