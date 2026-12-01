/**
 * 集成测试：身份、匿名会话、员工认证、RBAC、敏感字段加密（ARCH_SPEC Task 7 / §10.7）
 * 使用真实 PostgreSQL（docker compose up -d postgres），测试数据在结束后清理。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { KttError } from '../../packages/contracts/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildIdentityUseCases, type IdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import {
  AnonymousSessionService,
  PreferencesService,
  StaffAuthService,
  canAccessMerchantResource,
  decryptField,
  encryptField,
  hashIdentity,
  hashPassword,
  verifyAccessToken,
  type ActorContext,
  type VisitorRepositoryPort,
} from '../../packages/domain-identity/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
let repositories: Repositories;
let identity: IdentityUseCases;
const createdStaffIds: string[] = [];
const createdVisitorIds: string[] = [];
const createdIdentityIds: string[] = [];

/** 编译期契约：@ktt/db 的仓储必须满足领域定义的 Port（ARCH_SPEC §4.3 规则 4）。 */
function acceptsVisitorPort(port: VisitorRepositoryPort): void {
  void port;
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-identity' });
  repositories = createRepositories(context.db);
  identity = buildIdentityUseCases({ env, repositories });
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (createdStaffIds.length > 0) {
    await context.pool.query('DELETE FROM staff_refresh_tokens WHERE staff_user_id = ANY($1::uuid[])', [createdStaffIds]);
    await context.pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [createdStaffIds]);
    await context.pool.query('DELETE FROM staff_users WHERE id = ANY($1::uuid[])', [createdStaffIds]);
  }
  if (createdVisitorIds.length > 0) {
    await context.pool.query('DELETE FROM user_identities WHERE visitor_id = ANY($1::uuid[])', [createdVisitorIds]);
    await context.pool.query('DELETE FROM user_profiles WHERE visitor_id = ANY($1::uuid[])', [createdVisitorIds]);
    await context.pool.query('DELETE FROM visitors WHERE id = ANY($1::uuid[])', [createdVisitorIds]);
  }
  await context.close();
});

async function createStaff(overrides: { role: ActorContext['role']; merchantId: string | null }) {
  const username = 'it-' + randomUUID().slice(0, 12);
  const password = 'ItStaff!2026';
  const created = await repositories.staffUsers.create({
    username,
    passwordHash: hashPassword(password),
    role: overrides.role,
    displayName: '集成测试账号',
    merchantId: overrides.merchantId,
  });
  createdStaffIds.push(created.id);
  return { username, password, record: created };
}

describe('身份集成（真实 PostgreSQL）', () => {
  it('db 仓储满足领域 Port（结构化契约）', () => {
    acceptsVisitorPort(repositories.visitors);
    expect(typeof repositories.visitors.findById).toBe('function');
    expect(typeof repositories.visitors.setProfileConsent).toBe('function');
    expect(typeof repositories.staffUsers.recordLoginFailure).toBe('function');
    expect(typeof repositories.refreshTokens.markReplaced).toBe('function');
  });

  it('匿名会话：创建 -> 复位 -> Cookie 锚点为不可逆哈希', async () => {
    const service = new AnonymousSessionService({
      visitors: repositories.visitors,
      identities: repositories.identities,
      clock: { now: () => new Date() },
      ids: { next: () => randomUUID() },
      pepper: env.PHONE_HASH_PEPPER ?? 'dev-only-pepper-please-rotate',
    });
    const created = await service.open({ locale: 'ru-RU' });
    createdVisitorIds.push(created.visitorId);
    expect(created.created).toBe(true);

    const again = await service.open({ locale: 'ru-RU', existingVisitorId: created.visitorId });
    expect(again.created).toBe(false);
    expect(again.visitorId).toBe(created.visitorId);

    const anchors = await repositories.identities.listByVisitor(created.visitorId);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.identityHash).toBe(
      hashIdentity(created.visitorId, env.PHONE_HASH_PEPPER ?? 'dev-only-pepper-please-rotate'),
    );
    const stored = await context.pool.query<{ identity_hash: string; identity_ciphertext: Buffer | null }>(
      'SELECT identity_hash, identity_ciphertext FROM user_identities WHERE id = $1',
      [anchors[0]?.id],
    );
    expect(stored.rows[0]?.identity_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('敏感字段加密：手机号只以密文落库，可解密回读', async () => {
    const visitor = await repositories.visitors.create({ locale: 'zh-CN' });
    createdVisitorIds.push(visitor.id);
    const phone = '+7 701 555 66 77';
    const key = env.FIELD_ENCRYPTION_KEY ?? 'dev-only-field-key-32-bytes-long!';
    const record = await repositories.identities.upsert({
      visitorId: visitor.id,
      identityType: 'phone_kz',
      identityHash: hashIdentity(phone.replace(/\D/g, ''), env.PHONE_HASH_PEPPER ?? 'dev-only-pepper-please-rotate'),
      ciphertext: encryptField(phone, key),
      verifiedAt: new Date(),
    });
    createdIdentityIds.push(record.id);

    const raw = await context.pool.query<{ identity_ciphertext: Buffer; identity_hash: string }>(
      'SELECT identity_ciphertext, identity_hash FROM user_identities WHERE id = $1',
      [record.id],
    );
    const ciphertext = raw.rows[0]?.identity_ciphertext;
    expect(ciphertext).toBeTruthy();
    expect(Buffer.from(ciphertext).toString('utf8')).not.toContain('701');
    expect(decryptField(ciphertext, key)).toBe(phone);
    expect((raw.rows[0]?.identity_hash ?? '').length).toBe(64);
  });

  it('同意状态：撤回后 profileConsentRequired 再次为 true', async () => {
    const sessions = identity.anonymousSessions;
    const created = await sessions.open({ locale: 'kk-KZ' });
    createdVisitorIds.push(created.visitorId);
    const preferences = new PreferencesService({
      visitors: repositories.visitors,
      profiles: repositories.profiles,
      clock: { now: () => new Date() },
    });
    const granted = await preferences.update({ visitorId: created.visitorId, profileConsent: true });
    expect(granted.profileConsent).toBe(true);
    const reopened = await sessions.open({ locale: 'kk-KZ', existingVisitorId: created.visitorId });
    expect(reopened.profileConsentRequired).toBe(false);

    const revoked = await preferences.update({ visitorId: created.visitorId, profileConsent: false });
    expect(revoked.profileConsent).toBe(false);
    const afterRevoke = await sessions.open({ locale: 'kk-KZ', existingVisitorId: created.visitorId });
    expect(afterRevoke.profileConsentRequired).toBe(true);
  });

  it('员工认证：登录、锁定、刷新旋转与登出（真实表）', async () => {
    const staff = await createStaff({ role: 'merchant_admin', merchantId: null });
    const service = new StaffAuthService({
      staffUsers: repositories.staffUsers,
      refreshTokens: repositories.refreshTokens,
      auditLogs: repositories.auditLogs,
      clock: { now: () => new Date() },
      config: {
        accessTokenTtlSeconds: env.ACCESS_TOKEN_TTL_SECONDS,
        refreshTokenTtlSeconds: env.REFRESH_TOKEN_TTL_SECONDS,
        loginMaxFailures: env.LOGIN_MAX_FAILURES,
        loginLockMinutes: env.LOGIN_LOCK_MINUTES,
        accessTokenSecret: env.ACCESS_TOKEN_SECRET ?? 'dev-only-access-secret-32-bytes!!',
        fieldEncryptionKey: env.FIELD_ENCRYPTION_KEY ?? 'dev-only-field-key-32-bytes-long!',
      },
    });

    const login = await service.login({ username: staff.username, password: staff.password });
    expect(login.user.staffUserId).toBe(staff.record.id);
    const claims = verifyAccessToken(login.accessToken, env.ACCESS_TOKEN_SECRET ?? 'dev-only-access-secret-32-bytes!!', new Date());
    expect(claims?.sub).toBe(staff.record.id);

    // 刷新令牌单次使用
    const refreshed = await service.refresh({ refreshToken: login.refreshToken });
    await expect(service.refresh({ refreshToken: login.refreshToken })).rejects.toMatchObject({ code: 'KTT_1001' });
    expect(refreshed.refreshToken).not.toBe(login.refreshToken);

    // 脏登出：重复调用成功
    await service.logout({ refreshToken: refreshed.refreshToken });
    expect(await service.logout({ refreshToken: refreshed.refreshToken })).toEqual({ loggedOut: true });

    // 失败计数与锁定
    const lockable = await createStaff({ role: 'merchant_staff', merchantId: null });
    for (let attempt = 0; attempt < env.LOGIN_MAX_FAILURES; attempt += 1) {
      await expect(service.login({ username: lockable.username, password: 'wrong-password-1' })).rejects.toMatchObject({
        code: 'KTT_1001',
      });
    }
    await expect(service.login({ username: lockable.username, password: lockable.password })).rejects.toMatchObject({
      code: 'KTT_1100',
    });

    // 审计留痕
    const audits = await context.pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM audit_logs WHERE actor_id = $1 AND action = $2',
      [staff.record.id, 'staff.login'],
    );
    expect(Number(audits.rows[0]?.count ?? '0')).toBeGreaterThanOrEqual(1);
  });

  it('RBAC：商家员工不能跨商家访问，运营可跨商家', async () => {
    const merchantA = randomUUID();
    const merchantB = randomUUID();
    const staff: ActorContext = { staffUserId: randomUUID(), role: 'merchant_staff', merchantId: merchantA };
    const admin: ActorContext = { staffUserId: randomUUID(), role: 'merchant_admin', merchantId: merchantA };
    const operator: ActorContext = { staffUserId: randomUUID(), role: 'operator', merchantId: null };

    expect(canAccessMerchantResource(staff, 'merchant.order.read', merchantA)).toBe(true);
    expect(canAccessMerchantResource(staff, 'merchant.order.read', merchantB)).toBe(false);
    expect(canAccessMerchantResource(admin, 'merchant.inventory.write', merchantA)).toBe(true);
    expect(canAccessMerchantResource(admin, 'merchant.inventory.write', merchantB)).toBe(false);
    expect(canAccessMerchantResource(operator, 'admin.order.read', merchantB)).toBe(true);
    expect(canAccessMerchantResource(operator, 'admin.audit.read', null)).toBe(false);
  });
});


/** Task 21：/sessions/alipay 的 AuthPort 边界（stub Provider + 幂等 Upsert + KTT_2501 映射）。 */
describe('支付宝会话集成（真实 PostgreSQL + stub AuthPort）', () => {
  it('授权码换取会话并按支付宝 userId 幂等复用', async () => {
    const authCode = 'it-alipay-' + randomUUID();
    const first = await identity.alipaySessions.open({ authCode, locale: 'zh-CN' });
    createdVisitorIds.push(first.visitorId);
    expect(first.created).toBe(true);

    const again = await identity.alipaySessions.open({ authCode, locale: 'ru-RU' });
    expect(again.visitorId).toBe(first.visitorId);
    expect(again.created).toBe(false);

    const anchors = await repositories.identities.listByVisitor(first.visitorId);
    expect(anchors.some((row) => row.identityType === 'alipay_user_id')).toBe(true);
  });

  it('授权失败映射为 KTT_2501（不暴露供应商细节）', async () => {
    const error = await identity.alipaySessions
      .open({ authCode: 'stub-fail:boom', locale: 'zh-CN' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KttError);
    expect((error as KttError).code).toBe('KTT_2501');
  });
});
