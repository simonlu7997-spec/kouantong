/**
 * @ktt/domain-identity / application / staff-auth —— 员工认证（ARCH_SPEC §7.4）
 * 失败计数与锁定、Refresh 令牌单次使用 + 旋转、HS256 Access Token、可选 TOTP。
 */
import { KttError } from '@ktt/contracts';
import {
  decryptField,
  encryptField,
  generateOpaqueToken,
  generateTotpSecret,
  hashPassword,
  passwordNeedsRehash,
  sha256Hex,
  signAccessToken,
  verifyPassword,
  verifyTotp,
} from '../domain/crypto.ts';
import type {
  AuditRepositoryPort,
  ClockPort,
  RefreshTokenRepositoryPort,
  StaffRole,
  StaffUserRecord,
  StaffUserRepositoryPort,
} from '../ports/index.ts';

export interface StaffAuthConfig {
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  loginMaxFailures: number;
  loginLockMinutes: number;
  accessTokenSecret: string;
  fieldEncryptionKey: string;
  /**
   * 并发重复提交宽限窗口（毫秒，默认 5000）。
   * 同一 refresh 令牌在刚被消费后的窗口内再次出现，视为客户端竞态重复（拒绝本次、保留胜出会话）；
   * 超出窗口则判定为重放并吊销整族。见 refresh()。
   */
  reuseGraceMs?: number;
}

export interface StaffAuthDeps {
  staffUsers: StaffUserRepositoryPort;
  refreshTokens: RefreshTokenRepositoryPort;
  auditLogs: AuditRepositoryPort;
  clock: ClockPort;
  config: StaffAuthConfig;
}

export interface StaffLoginInput {
  username: string;
  password: string;
  totpCode?: string;
  requestId?: string | null;
  ipHash?: string | null;
}

export interface StaffLoginResult {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  user: {
    staffUserId: string;
    username: string;
    displayName: string;
    role: StaffRole;
    merchantId: string | null;
  };
}

export interface StaffRefreshResult {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  staffUserId: string;
}

export class StaffAuthService {
  readonly deps: StaffAuthDeps;

  constructor(deps: StaffAuthDeps) {
    this.deps = deps;
  }

  async login(input: StaffLoginInput): Promise<StaffLoginResult> {
    const now = this.deps.clock.now();
    const staff = await this.deps.staffUsers.findByUsername(input.username);
    if (!staff || staff.status !== 'active') {
      throw new KttError('KTT_1001', '用户名或密码错误');
    }
    if (staff.lockedUntil && staff.lockedUntil.getTime() > now.getTime()) {
      throw new KttError('KTT_1100', '账号已临时锁定，请稍后再试', {
        lockedUntil: staff.lockedUntil.toISOString(),
      });
    }
    const passwordOk = verifyPassword(input.password, staff.passwordHash);
    if (!passwordOk) {
      await this.registerFailure(staff, now);
      throw new KttError('KTT_1001', '用户名或密码错误');
    }
    // TOTP 改为**可选的二次验证**（2026-10-12 所有者决定，此前 super_admin 强制）：
    // 仅当该账号已绑定 TOTP 密钥时才校验动态码（见 checkTotp），不再按角色强制。
    // 注：此变更偏离 ARCH_SPEC §2.4「super_admin 强制 TOTP」，属所有者决策，待基线与文档同步。
    const totpOk = this.checkTotp(staff, input.totpCode, now);
    if (!totpOk) {
      await this.registerFailure(staff, now);
      throw new KttError('KTT_1001', '用户名或密码错误');
    }
    await this.deps.staffUsers.recordLoginSuccess(staff.id, now);
    // 渐进迁移：历史 scrypt 哈希在登录成功后升级为基线 Argon2id（ARCH_SPEC §2.4）。
    if (passwordNeedsRehash(staff.passwordHash)) {
      await this.deps.staffUsers.updatePasswordHash(staff.id, hashPassword(input.password), now);
    }
    const tokens = await this.issueTokens(staff, now);
    await this.deps.auditLogs.append({
      actorType: 'staff',
      actorId: staff.id,
      action: 'staff.login',
      resourceType: 'staff_user',
      resourceId: staff.id,
      requestId: input.requestId ?? null,
      ipHash: input.ipHash ?? null,
      beforeData: null,
      afterData: { role: staff.role, merchantId: staff.merchantId },
    });
    return {
      accessToken: tokens.accessToken,
      expiresIn: this.deps.config.accessTokenTtlSeconds,
      refreshToken: tokens.refreshToken,
      user: {
        staffUserId: staff.id,
        username: staff.username,
        displayName: staff.displayName,
        role: staff.role,
        merchantId: staff.merchantId,
      },
    };
  }

  /**
   * 旋转刷新（ARCH_SPEC §7.4：单次令牌只能使用一次）。
   * 通过仓储的原子消费（UPDATE ... WHERE revoked_at IS NULL RETURNING）保证并发重放只有一个成功。
   * 检测到已消费令牌再次出现时：拒绝并写审计；超出并发宽限窗口则视为重放，吊销该员工整族刷新令牌。
   */
  async refresh(input: {
    refreshToken: string;
    requestId?: string | null;
    ipHash?: string | null;
  }): Promise<StaffRefreshResult> {
    const now = this.deps.clock.now();
    const rawToken = generateOpaqueToken();
    const rotation = await this.deps.refreshTokens.rotate({
      tokenHash: sha256Hex(input.refreshToken),
      at: now,
      nextTokenHash: sha256Hex(rawToken),
      nextExpiresAt: new Date(now.getTime() + this.deps.config.refreshTokenTtlSeconds * 1000),
    });

    if (rotation.outcome === 'invalid') {
      throw new KttError('KTT_1001', '刷新令牌无效或已过期');
    }

    if (rotation.outcome === 'reused') {
      const { existing } = rotation;
      const revokedAt = existing.revokedAt;
      const grace = this.deps.config.reuseGraceMs ?? 5000;
      const withinGrace =
        revokedAt !== null && now.getTime() >= revokedAt.getTime() && now.getTime() - revokedAt.getTime() <= grace;
      if (withinGrace) {
        // 客户端竞态重复：拒绝本次，但不吊销胜出会话的新令牌。
        await this.deps.auditLogs.append({
          actorType: 'staff',
          actorId: existing.staffUserId,
          action: 'staff.refresh.concurrent_rejected',
          resourceType: 'staff_refresh_token',
          resourceId: existing.id,
          requestId: input.requestId ?? null,
          ipHash: input.ipHash ?? null,
          beforeData: { revokedAt: revokedAt.toISOString() },
          afterData: { outcome: 'rejected' },
        });
        throw new KttError('KTT_1001', '刷新令牌已被并发使用');
      }
      // 重放：已消费令牌被再次使用，吊销整族并留痕。
      const familyRevoked = await this.deps.refreshTokens.revokeActiveByStaff(existing.staffUserId, now);
      await this.deps.auditLogs.append({
        actorType: 'staff',
        actorId: existing.staffUserId,
        action: 'staff.refresh.replay_detected',
        resourceType: 'staff_refresh_token',
        resourceId: existing.id,
        requestId: input.requestId ?? null,
        ipHash: input.ipHash ?? null,
        beforeData: { revokedAt: revokedAt === null ? null : revokedAt.toISOString() },
        afterData: { familyRevoked },
      });
      throw new KttError('KTT_1001', '刷新令牌无效或已被使用');
    }

    const staff = await this.deps.staffUsers.findById(rotation.consumed.staffUserId);
    if (!staff || staff.status !== 'active') {
      await this.deps.refreshTokens.revoke(rotation.created.id, now);
      throw new KttError('KTT_1001', '账号不可用');
    }
    const accessToken = signAccessToken(
      { sub: staff.id, role: staff.role, merchantId: staff.merchantId, sid: rotation.created.id },
      this.deps.config.accessTokenSecret,
      this.deps.config.accessTokenTtlSeconds,
      now,
    );
    await this.deps.auditLogs.append({
      actorType: 'staff',
      actorId: staff.id,
      action: 'staff.refresh',
      resourceType: 'staff_refresh_token',
      resourceId: rotation.created.id,
      requestId: input.requestId ?? null,
      ipHash: input.ipHash ?? null,
      beforeData: { consumedId: rotation.consumed.id },
      afterData: { issuedId: rotation.created.id },
    });
    return {
      accessToken,
      expiresIn: this.deps.config.accessTokenTtlSeconds,
      refreshToken: rawToken,
      staffUserId: staff.id,
    };
  }

  /** 重复登出视为成功（幂等）。 */
  async logout(input: { refreshToken: string }): Promise<{ loggedOut: true }> {
    const now = this.deps.clock.now();
    const stored = await this.deps.refreshTokens.findByHash(sha256Hex(input.refreshToken));
    if (stored && stored.revokedAt === null) {
      await this.deps.refreshTokens.revoke(stored.id, now);
    }
    return { loggedOut: true };
  }

  /** 为员工启用 TOTP：密钥以 AES-256-GCM 密文入库。 */
  enableTotp(secret?: string): { plaintextSecret: string; ciphertext: Buffer } {
    const plaintextSecret = secret ?? generateTotpSecret();
    return {
      plaintextSecret,
      ciphertext: encryptField(plaintextSecret, this.deps.config.fieldEncryptionKey),
    };
  }

  private checkTotp(staff: StaffUserRecord, code: string | undefined, now: Date): boolean {
    if (!staff.totpSecretCiphertext) return true;
    if (!code) return false;
    try {
      const secret = decryptField(staff.totpSecretCiphertext, this.deps.config.fieldEncryptionKey);
      return verifyTotp(secret, code, now);
    } catch {
      return false;
    }
  }

  private async registerFailure(staff: StaffUserRecord, now: Date): Promise<void> {
    const attempts = staff.failedLoginCount + 1;
    const shouldLock = attempts >= this.deps.config.loginMaxFailures;
    const lockedUntil = shouldLock ? new Date(now.getTime() + this.deps.config.loginLockMinutes * 60000) : null;
    await this.deps.staffUsers.recordLoginFailure(staff.id, {
      failedLoginCount: shouldLock ? 0 : attempts,
      lockedUntil,
      at: now,
    });
  }

  private async issueTokens(
    staff: StaffUserRecord,
    now: Date,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const refreshToken = generateOpaqueToken();
    const stored = await this.deps.refreshTokens.insert({
      staffUserId: staff.id,
      tokenHash: sha256Hex(refreshToken),
      expiresAt: new Date(now.getTime() + this.deps.config.refreshTokenTtlSeconds * 1000),
    });
    const accessToken = signAccessToken(
      { sub: staff.id, role: staff.role, merchantId: staff.merchantId, sid: stored.id },
      this.deps.config.accessTokenSecret,
      this.deps.config.accessTokenTtlSeconds,
      now,
    );
    return { accessToken, refreshToken };
  }
}
