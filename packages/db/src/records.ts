/**
 * 仓储返回值（Record）形状。
 * 领域包（如 @ktt/domain-identity）以同名接口声明 Port；db 侧以结构化类型满足它们，
 * 因此本文件不导入任何领域包（ARCH_SPEC §4.3 规则 4）。
 */
import type {
  AppLocale,
  ActorType,
  IdentityType,
  PriceBand,
  RecordStatus,
  StaffRole,
} from './types.ts';

export interface VisitorRecord {
  id: string;
  preferredLocale: AppLocale;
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
  priceBand: PriceBand | null;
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
  actorType: ActorType;
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  ipHash: string | null;
  beforeData: unknown;
  afterData: unknown;
}

export interface IdempotencyRecord {
  scope: string;
  key: string;
  requestHash: string;
  responseStatus: number | null;
  responseBody: unknown;
  resourceId: string | null;
  expiresAt: Date;
  createdAt: Date;
}

export function toDate(value: Date | string | null): Date | null {
  if (value === null) return null;
  return value instanceof Date ? value : new Date(value);
}

export function toJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}
