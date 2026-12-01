/**
 * 集成测试：密码与高权限账号策略对齐冻结安全基线（审查 P1-10 / ARCH_SPEC §2.4、§6.4）。
 * 需要真实 PostgreSQL；另含不依赖数据库的种子环境收敛用例。
 */
import { randomUUID, scryptSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createRuntime, type ApiRuntime } from '../../apps/api/src/index.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';
import { encryptField, hashPassword, totpCode } from '../../packages/domain-identity/src/index.ts';
import { runSeed } from '../../packages/db/seeds/seed.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
const runtime: ApiRuntime = createRuntime(env);
const fieldKey = env.FIELD_ENCRYPTION_KEY ?? 'dev-only-FIELD_ENCRYPTION_KEY-placeholder-0000000000';
let app: Awaited<ReturnType<typeof buildServer>>;
const createdStaffIds: string[] = [];

function legacyScryptHash(password: string): string {
  const salt = Buffer.from('0123456789abcdef', 'utf8');
  const derived = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return ['scrypt', 16384, 8, 1, salt.toString('base64'), derived.toString('base64')].join('$');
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

async function createStaff(input: {
  role: 'merchant_admin' | 'super_admin';
  passwordHash: string;
}): Promise<{ id: string; username: string; password: string }> {
  const username = 'it-hard-' + randomUUID().slice(0, 10);
  const password = 'ItHardening!2026';
  const created = await runtime.repositories.staffUsers.create({
    username,
    passwordHash: input.passwordHash,
    role: input.role,
    displayName: '加固测试账号',
    merchantId: null,
  });
  createdStaffIds.push(created.id);
  return { id: created.id, username, password };
}

function login(username: string, password: string, totpCodeValue?: string) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/staff/auth/login',
    payload: { username, password, ...(totpCodeValue ? { totpCode: totpCodeValue } : {}) },
  });
}

describe('口令哈希基线（P1-10，Argon2id + 渐进迁移）', () => {
  it('新口令使用 Argon2id，历史 scrypt 在登录成功后升级', async () => {
    const staff = await createStaff({ role: 'merchant_admin', passwordHash: legacyScryptHash('ItHardening!2026') });
    const before = await runtime.context.pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM staff_users WHERE id = $1',
      [staff.id],
    );
    expect(before.rows[0]?.password_hash.startsWith('scrypt$')).toBe(true);

    const response = await login(staff.username, staff.password);
    expect(response.statusCode).toBe(200);

    const after = await runtime.context.pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM staff_users WHERE id = $1',
      [staff.id],
    );
    expect(after.rows[0]?.password_hash.startsWith('argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
  });

  it('新账号口令哈希即为 Argon2id', () => {
    const hash = hashPassword('ItHardening!2026');
    expect(hash.startsWith('argon2id$')).toBe(true);
  });
});

// 2026-10-12 所有者决定：取消 super_admin 强制 TOTP（原 P1-10 策略），改为可选二次验证。
describe('super_admin TOTP（P1-10；2026-10-12 起改为可选）', () => {
  it('未绑定 TOTP 的超管可仅用口令登录（不再按角色强制）', async () => {
    const staff = await createStaff({ role: 'super_admin', passwordHash: hashPassword('ItHardening!2026') });
    const response = await login(staff.username, staff.password);
    expect(response.statusCode).toBe(200);
    expect(response.json().data.user.role).toBe('super_admin');

    const audits = await runtime.context.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM audit_logs WHERE actor_id = $1 AND action = 'staff.login.totp_required'",
      [staff.id],
    );
    expect(Number(audits.rows[0]?.count ?? '0')).toBe(0);
  });

  it('绑定 TOTP 后需正确动态码方可登录', async () => {
    const staff = await createStaff({ role: 'super_admin', passwordHash: hashPassword('ItHardening!2026') });
    const secret = 'JBSWY3DPEHPK3PXP';
    await runtime.repositories.staffUsers.setTotpSecret(staff.id, encryptField(secret, fieldKey), new Date());

    const withoutCode = await login(staff.username, staff.password);
    expect(withoutCode.statusCode).toBe(401);

    const code = totpCode(secret, new Date());
    const ok = await login(staff.username, staff.password, code);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.user.role).toBe('super_admin');
  });
});

describe('种子环境收敛（P1-10，不依赖数据库）', () => {
  const originalEnv = process.env.KTT_ENV;
  const originalPassword = process.env.KTT_SEED_PASSWORD;

  afterAll(() => {
    if (originalEnv === undefined) delete process.env.KTT_ENV;
    else process.env.KTT_ENV = originalEnv;
    if (originalPassword === undefined) delete process.env.KTT_SEED_PASSWORD;
    else process.env.KTT_SEED_PASSWORD = originalPassword;
  });

  it('KTT_ENV=production 硬拒绝种子', async () => {
    process.env.KTT_ENV = 'production';
    delete process.env.KTT_SEED_PASSWORD;
    await expect(runSeed({} as never)).rejects.toThrow(/production/);
  });

  it('KTT_ENV=staging 缺少 KTT_SEED_PASSWORD 时拒绝默认口令', async () => {
    process.env.KTT_ENV = 'staging';
    delete process.env.KTT_SEED_PASSWORD;
    await expect(runSeed({} as never)).rejects.toThrow(/KTT_SEED_PASSWORD/);
  });
});
