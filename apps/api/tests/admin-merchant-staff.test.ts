/**
 * A 项：管理端建商户时同时创建首个商家管理员账号（POST /admin/merchants 的 initialStaff）。
 *
 * 背景：此前后台没有建号入口，商户账号只能靠 seed/接口造 —— 餐饮/休闲商家实际「登不进来」。
 * 本文件锁住三条契约：
 *   1) 带 initialStaff 建商户 → 返回 staffUser（role=merchant_admin，绑定新商户）
 *   2) 该账号能直接登录，且会话里带正确 merchantId / role
 *   3) 用户名冲突时整单失败（不允许静默建出无账号的商户）
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRepositories } from '@ktt/db';
import { hashPassword, verifyPassword } from '@ktt/domain-identity';
import { buildServer } from '../src/bootstrap/server.ts';
import { createRuntime } from '../src/index.ts';
import { testEnv } from './test-env.ts';

const env = testEnv();
const runtime = createRuntime(env);
const repositories = createRepositories(runtime.context.db);

const ADMIN = { username: 'admin', password: 'DevStaff!2026' } as const;
const NEW_STAFF = { username: 'probe-rest-admin-' + Date.now().toString(36), password: 'ProbePass!2026' } as const;

let app: Awaited<ReturnType<typeof buildServer>>;
let token = '';
const createdMerchantIds: string[] = [];

async function ensureAdmin(): Promise<void> {
  const existing = await repositories.staffUsers.findByUsername(ADMIN.username);
  if (!existing) throw new Error('缺少 super_admin 账号 admin，请先 pnpm db:seed');
  if (!verifyPassword(ADMIN.password, existing.passwordHash)) {
    await repositories.staffUsers.updatePasswordHash(existing.id, hashPassword(ADMIN.password), new Date());
  }
}

function auth(): Record<string, string> {
  return { authorization: 'Bearer ' + token };
}

async function createMerchant(initialStaff?: { username: string; password: string }) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/admin/merchants',
    headers: { ...auth(), 'idempotency-key': 'a-item-' + Date.now() + '-' + Math.random().toString(36).slice(2) },
    payload: {
      category: 'restaurant',
      legalName: 'A 项测试餐厅 ' + Date.now(),
      displayName: 'A 项测试餐厅',
      addressText: '霍尔果斯测试路 1 号',
      translations: [{ locale: 'zh-CN', displayName: 'A 项测试餐厅', summary: '', addressText: '霍尔果斯测试路 1 号', notices: null }],
      // 契约里 initialStaff.role 是必填（staffRoleSchema），漏传会被 zod 拦成 400。
      ...(initialStaff
        ? { initialStaff: { ...initialStaff, displayName: 'A 项测试管理员', role: 'merchant_admin' } }
        : {}),
    },
  });
}

beforeAll(async () => {
  await ensureAdmin();
  app = await buildServer({ env, context: runtime.context, identity: runtime.identity });
  await app.ready();
  const login = await app.inject({ method: 'POST', url: '/api/v1/staff/auth/login', payload: ADMIN });
  expect(login.statusCode).toBe(200);
  token = login.json().data.accessToken as string;
});

afterAll(async () => {
  try {
    if (createdMerchantIds.length > 0) {
      await runtime.context.pool.query(
        'DELETE FROM staff_refresh_tokens WHERE staff_user_id IN (SELECT id FROM staff_users WHERE merchant_id = ANY($1::uuid[]))',
        [createdMerchantIds],
      );
      await runtime.context.pool.query('DELETE FROM staff_users WHERE merchant_id = ANY($1::uuid[])', [createdMerchantIds]);
      await runtime.context.pool.query('DELETE FROM merchant_translations WHERE merchant_id = ANY($1::uuid[])', [createdMerchantIds]);
      await runtime.context.pool.query('DELETE FROM merchants WHERE id = ANY($1::uuid[])', [createdMerchantIds]);
    }
  } finally {
    await app?.close();
  }
});

describe('A 项：建商户时创建首个商家管理员账号', () => {
  it('带 initialStaff 建商户 → 返回 staffUser 且能登录并绑定该商户', async () => {
    const res = await createMerchant(NEW_STAFF);
    expect(res.statusCode).toBe(200);
    const data = res.json().data as {
      merchant: { merchantId: string };
      staffUser?: { staffUserId: string; username: string; role: string };
    };
    createdMerchantIds.push(data.merchant.merchantId);
    expect(data.staffUser, '带 initialStaff 时必须返回 staffUser').toBeTruthy();
    expect(data.staffUser?.username).toBe(NEW_STAFF.username);
    expect(data.staffUser?.role).toBe('merchant_admin');

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/staff/auth/login',
      payload: { username: NEW_STAFF.username, password: NEW_STAFF.password },
    });
    expect(login.statusCode).toBe(200);
    const user = login.json().data.user as { role: string; merchantId: string | null };
    expect(user.role).toBe('merchant_admin');
    expect(user.merchantId).toBe(data.merchant.merchantId);
  });

  it('不带 initialStaff 时仍可建商户，但不产生账号', async () => {
    const res = await createMerchant();
    expect(res.statusCode).toBe(200);
    const data = res.json().data as { merchant: { merchantId: string }; staffUser?: unknown };
    createdMerchantIds.push(data.merchant.merchantId);
    expect(data.staffUser).toBeUndefined();
  });

  it('用户名冲突时整单失败（不允许建出无账号的商户）', async () => {
    const before = await runtime.context.pool.query('SELECT count(*)::int AS n FROM merchants');
    const res = await createMerchant(NEW_STAFF);
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    const after = await runtime.context.pool.query('SELECT count(*)::int AS n FROM merchants');
    expect(after.rows[0].n, '账号冲突时不应留下半成品商户').toBe(before.rows[0].n);
  });
});
