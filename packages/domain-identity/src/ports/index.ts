/**
 * @ktt/domain-identity / ports —— 领域定义的仓储与平台 Port（ARCH_SPEC §4.3 规则 4）
 * 领域包不导入 Kysely / pg / SQL；由 @ktt/db 提供结构化实现。
 */
export type Locale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type StaffRole = 'merchant_staff' | 'merchant_admin' | 'operator' | 'super_admin';
export type IdentityType = 'visitor_cookie' | 'alipay_user_id' | 'phone_cn' | 'phone_kz';
export type RecordStatus = 'draft' | 'pending_review' | 'active' | 'suspended' | 'archived';

export interface VisitorRecord {
  id: string;
  preferredLocale: Locale;
  profileConsentAt: Date | null;
  consentRevokedAt: Date | null;
  lastSeenAt: Date;
  createdAt: Date;
}

export interface IdentityRecord {
  id: string;
  visitorId: string;
  identityType: IdentityType;
  identityHash: string;
  verifiedAt: Date | null;
  createdAt: Date;
}

export interface ProfileRecord {
  visitorId: string;
  routeText: string | null;
  vehicleType: string | null;
  priceBand: 'budget' | 'mid' | 'premium' | null;
  visitFrequency: string | null;
  preferences: Record<string, unknown>;
  updatedAt: Date;
}

export interface StaffUserRecord {
  id: string;
  merchantId: string | null;
  username: string;
  passwordHash: string;
  role: StaffRole;
  displayName: string;
  totpSecretCiphertext: Buffer | null;
  failedLoginCount: number;
  lockedUntil: Date | null;
  status: RecordStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface StaffRefreshTokenRecord {
  id: string;
  staffUserId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
  createdAt: Date;
}

export interface AuditLogWrite {
  actorType: 'staff' | 'visitor' | 'system';
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  ipHash: string | null;
  beforeData: unknown;
  afterData: unknown;
}

export interface VisitorRepositoryPort {
  create(input: { locale: Locale; at?: Date }): Promise<VisitorRecord>;
  findById(id: string): Promise<VisitorRecord | null>;
  touch(id: string, at: Date): Promise<void>;
  updateLocale(id: string, locale: Locale, at: Date): Promise<void>;
  setProfileConsent(id: string, granted: boolean, at: Date): Promise<VisitorRecord>;
}

export interface IdentityRepositoryPort {
  upsert(input: {
    visitorId: string;
    identityType: IdentityType;
    identityHash: string;
    ciphertext: Buffer | null;
    verifiedAt: Date | null;
  }): Promise<IdentityRecord>;
  findByHash(identityType: IdentityType, identityHash: string): Promise<IdentityRecord | null>;
  listByVisitor(visitorId: string): Promise<IdentityRecord[]>;
}

export interface ProfileRepositoryPort {
  get(visitorId: string): Promise<ProfileRecord | null>;
  upsert(input: {
    visitorId: string;
    routeText?: string | null;
    vehicleType?: string | null;
    priceBand?: 'budget' | 'mid' | 'premium' | null;
    visitFrequency?: string | null;
    preferences?: Record<string, unknown>;
    at: Date;
  }): Promise<ProfileRecord>;
  /**
   * 去标识化（ARCH_SPEC §2.4：撤回同意后执行去标识化任务）：
   * 清空路线/车型/价格带/访问频次与偏好明细，保留画像行（身份延续与后续重新授权）。
   * 返回去标识化后的记录；不存在时返回 null（不隐式创建空行）。
   */
  deidentify(input: { visitorId: string; at: Date }): Promise<ProfileRecord | null>;
}

export interface StaffUserRepositoryPort {
  findByUsername(username: string): Promise<StaffUserRecord | null>;
  findById(id: string): Promise<StaffUserRecord | null>;
  recordLoginFailure(
    id: string,
    input: { failedLoginCount: number; lockedUntil: Date | null; at: Date },
  ): Promise<void>;
  recordLoginSuccess(id: string, at: Date): Promise<void>;
  updatePasswordHash(id: string, passwordHash: string, at: Date): Promise<void>;
}

/** 原子旋转结果：rotated = 唯一成功者；reused = 令牌已被消费（重放/并发重复）；invalid = 不存在或已过期。 */
export type RefreshRotationResult =
  | { outcome: 'rotated'; consumed: StaffRefreshTokenRecord; created: StaffRefreshTokenRecord }
  | { outcome: 'reused'; existing: StaffRefreshTokenRecord }
  | { outcome: 'invalid' };

export interface RefreshTokenRepositoryPort {
  insert(input: { staffUserId: string; tokenHash: string; expiresAt: Date }): Promise<StaffRefreshTokenRecord>;
  findByHash(tokenHash: string): Promise<StaffRefreshTokenRecord | null>;
  revoke(id: string, at: Date): Promise<void>;
  markReplaced(id: string, replacedById: string): Promise<void>;
  /**
   * 原子消费旧令牌并签发新令牌（ARCH_SPEC §7.4：单次令牌只能使用一次）。
   * 以 `UPDATE ... WHERE revoked_at IS NULL RETURNING` 抢占旧令牌，并在同一事务内插入新令牌与回填替换链；
   * 并发重放同一 refresh 时仅有一个调用得到 `rotated`，其余得到 `reused`。
   */
  rotate(input: {
    tokenHash: string;
    at: Date;
    nextTokenHash: string;
    nextExpiresAt: Date;
  }): Promise<RefreshRotationResult>;
  /** 撤销某员工全部未撤销的刷新令牌（重放检测时的整族吊销）；返回受影响行数。 */
  revokeActiveByStaff(staffUserId: string, at: Date): Promise<number>;
}

export interface AuditRepositoryPort {
  append(entry: AuditLogWrite): Promise<void>;
}

export interface ClockPort {
  now(): Date;
}

export interface IdGeneratorPort {
  next(): string;
}

export const systemClock: ClockPort = { now: () => new Date() };
