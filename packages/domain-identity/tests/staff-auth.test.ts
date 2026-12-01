import { scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { KttError } from '@ktt/contracts';
import { StaffAuthService, type StaffAuthConfig } from '../src/application/staff-auth.ts';
import { encryptField, hashPassword, totpCode, verifyAccessToken } from '../src/domain/crypto.ts';

/** 历史 scrypt 哈希（验证渐进迁移路径）。 */
function legacyScryptHash(password: string): string {
  const salt = Buffer.from('0123456789abcdef', 'utf8');
  const derived = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return ['scrypt', 16384, 8, 1, salt.toString('base64'), derived.toString('base64')].join('$');
}
import {
  FixedClock,
  InMemoryRefreshTokenRepository,
  InMemoryStaffUserRepository,
  RecordingAuditRepository,
  staffRecord,
} from './fakes.ts';

const NOW = new Date('2026-10-08T04:00:00.000Z');
const SECRET = 'dev-only-access-secret-32-bytes!!';
const FIELD_KEY = 'dev-only-field-key-32-bytes-long!';

const config: StaffAuthConfig = {
  accessTokenTtlSeconds: 900,
  refreshTokenTtlSeconds: 604800,
  loginMaxFailures: 3,
  loginLockMinutes: 15,
  accessTokenSecret: SECRET,
  fieldEncryptionKey: FIELD_KEY,
};

function setup(options: { totpSecret?: string | null } = {}) {
  const clock = new FixedClock(NOW);
  const staffUsers = new InMemoryStaffUserRepository();
  const refreshTokens = new InMemoryRefreshTokenRepository();
  const auditLogs = new RecordingAuditRepository();
  const service = new StaffAuthService({ staffUsers, refreshTokens, auditLogs, clock, config });
  const record = staffRecord({
    passwordHash: hashPassword('DevStaff!2026'),
    totpSecretCiphertext: options.totpSecret ? encryptField(options.totpSecret, FIELD_KEY) : null,
  });
  staffUsers.seed(record);
  return { clock, staffUsers, refreshTokens, auditLogs, service, record };
}

describe('员工认证（ARCH_SPEC §7.4）', () => {
  it('正确口令登录：签发 Access Token 与 Refresh Token，并写审计', async () => {
    const ctx = setup();
    const result = await ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' });
    expect(result.user.role).toBe('merchant_admin');
    expect(result.expiresIn).toBe(900);
    const claims = verifyAccessToken(result.accessToken, SECRET, NOW);
    expect(claims?.sub).toBe(ctx.record.id);
    expect(ctx.auditLogs.entries[0]?.action).toBe('staff.login');
    expect(ctx.refreshTokens.rows.size).toBe(1);
  });

  it('口令错误按次数计数，达到上限后锁定并返回 KTT_1100', async () => {
    const ctx = setup();
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await expect(ctx.service.login({ username: 'demo-admin', password: 'bad-password' })).rejects.toMatchObject({
        code: 'KTT_1001',
      });
    }
    await expect(ctx.service.login({ username: 'demo-admin', password: 'bad-password' })).rejects.toMatchObject({
      code: 'KTT_1001',
    });
    // 第 3 次失败后写入锁定
    const locked = ctx.staffUsers.rows.get(ctx.record.id);
    expect(locked?.lockedUntil).not.toBeNull();
    await expect(ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' })).rejects.toMatchObject({
      code: 'KTT_1100',
    });
  });

  it('开启 TOTP 后必须提供正确动态码', async () => {
    const { totpCode } = await import('../src/domain/crypto.ts');
    const ctx = setup({ totpSecret: 'JBSWY3DPEHPK3PXP' });
    await expect(ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' })).rejects.toMatchObject({
      code: 'KTT_1001',
    });
    const code = totpCode('JBSWY3DPEHPK3PXP', NOW);
    const ok = await ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026', totpCode: code });
    expect(ok.user.staffUserId).toBe(ctx.record.id);
  });

  it('登录成功后清零失败计数', async () => {
    const ctx = setup();
    await expect(ctx.service.login({ username: 'demo-admin', password: 'bad-password' })).rejects.toMatchObject({
      code: 'KTT_1001',
    });
    await ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' });
    expect(ctx.staffUsers.rows.get(ctx.record.id)?.failedLoginCount).toBe(0);
  });

  it('Refresh 令牌单次使用：旋转后旧令牌立即失效', async () => {
    const ctx = setup();
    const login = await ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' });
    const refreshed = await ctx.service.refresh({ refreshToken: login.refreshToken });
    expect(refreshed.refreshToken).not.toBe(login.refreshToken);
    await expect(ctx.service.refresh({ refreshToken: login.refreshToken })).rejects.toMatchObject({
      code: 'KTT_1001',
    });
    const again = await ctx.service.refresh({ refreshToken: refreshed.refreshToken });
    expect(again.staffUserId).toBe(ctx.record.id);
  });

  it('过期 Refresh 令牌被拒绝', async () => {
    const ctx = setup();
    const login = await ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' });
    ctx.clock.advanceMs(604801_000);
    await expect(ctx.service.refresh({ refreshToken: login.refreshToken })).rejects.toMatchObject({
      code: 'KTT_1001',
    });
  });

  it('登出幂等：重复调用均返回 loggedOut', async () => {
    const ctx = setup();
    const login = await ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' });
    expect(await ctx.service.logout({ refreshToken: login.refreshToken })).toEqual({ loggedOut: true });
    expect(await ctx.service.logout({ refreshToken: login.refreshToken })).toEqual({ loggedOut: true });
    expect(await ctx.service.logout({ refreshToken: 'unknown-token' })).toEqual({ loggedOut: true });
  });

  it('未知用户与停用账号返回 KTT_1001，不泄漏差异', async () => {
    const ctx = setup();
    await expect(ctx.service.login({ username: 'nobody', password: 'DevStaff!2026' })).rejects.toBeInstanceOf(KttError);
    ctx.staffUsers.rows.get(ctx.record.id)!.status = 'suspended';
    await expect(ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' })).rejects.toMatchObject({
      code: 'KTT_1001',
    });
  });

  it('TOTP 密钥以 AES-256-GCM 密文保存', () => {
    const ctx = setup();
    const { plaintextSecret, ciphertext } = ctx.service.enableTotp();
    expect(plaintextSecret).toMatch(/^[A-Z2-7]+$/);
    expect(ciphertext).toBeInstanceOf(Buffer);
    expect(ciphertext.toString('utf8')).not.toContain(plaintextSecret);
  });

  // 2026-10-12 所有者决定：取消 super_admin 强制 TOTP，改为「已绑定才校验」的可选二次验证。
  it('super_admin 未绑定 TOTP 时可仅用口令登录（不再按角色强制）', async () => {
    const ctx = setup();
    ctx.staffUsers.rows.get(ctx.record.id)!.role = 'super_admin';
    const ok = await ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' });
    expect(ok.user.staffUserId).toBe(ctx.record.id);
    expect(ctx.auditLogs.entries.some((entry) => entry.action === 'staff.login.totp_required')).toBe(false);
  });

  it('super_admin 启用 TOTP 后必须提供正确动态码', async () => {
    const ctx = setup({ totpSecret: 'JBSWY3DPEHPK3PXP' });
    ctx.staffUsers.rows.get(ctx.record.id)!.role = 'super_admin';
    await expect(
      ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' }),
    ).rejects.toMatchObject({ code: 'KTT_1001' });
    const code = totpCode('JBSWY3DPEHPK3PXP', NOW);
    const ok = await ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026', totpCode: code });
    expect(ok.user.staffUserId).toBe(ctx.record.id);
  });

  it('历史 scrypt 口令登录成功后渐进升级为 Argon2id', async () => {
    const ctx = setup();
    const row = ctx.staffUsers.rows.get(ctx.record.id)!;
    row.passwordHash = legacyScryptHash('DevStaff!2026');
    await ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' });
    expect(ctx.staffUsers.rows.get(ctx.record.id)!.passwordHash.startsWith('argon2id$')).toBe(true);
  });

  it('并发刷新同一令牌：仅一个成功、其余被拒', async () => {
    const ctx = setup();
    const login = await ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' });
    const results = await Promise.allSettled([
      ctx.service.refresh({ refreshToken: login.refreshToken }),
      ctx.service.refresh({ refreshToken: login.refreshToken }),
    ]);
    const fulfilled = results.filter((entry) => entry.status === 'fulfilled');
    const rejected = results.filter((entry) => entry.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    for (const entry of rejected) {
      expect((entry as PromiseRejectedResult).reason).toMatchObject({ code: 'KTT_1001' });
    }
  });

  it('已消费刷新令牌超出宽限窗口后重放：拒绝并吊销整族', async () => {
    const ctx = setup();
    const login = await ctx.service.login({ username: 'demo-admin', password: 'DevStaff!2026' });
    const refreshed = await ctx.service.refresh({ refreshToken: login.refreshToken });
    ctx.clock.advanceMs(10_000);
    await expect(ctx.service.refresh({ refreshToken: login.refreshToken })).rejects.toMatchObject({
      code: 'KTT_1001',
    });
    expect(ctx.auditLogs.entries.some((entry) => entry.action === 'staff.refresh.replay_detected')).toBe(true);
    await expect(ctx.service.refresh({ refreshToken: refreshed.refreshToken })).rejects.toMatchObject({
      code: 'KTT_1001',
    });
  });
});
