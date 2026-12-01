/** 领域单测用的内存实现（不依赖数据库）。 */
import { randomUUID } from 'node:crypto';
import type {
  AuditLogWrite,
  AuditRepositoryPort,
  ClockPort,
  IdentityRecord,
  IdentityRepositoryPort,
  ProfileRecord,
  ProfileRepositoryPort,
  RefreshRotationResult,
  RefreshTokenRepositoryPort,
  StaffRefreshTokenRecord,
  StaffUserRecord,
  StaffUserRepositoryPort,
  VisitorRecord,
  VisitorRepositoryPort,
} from '../src/ports/index.ts';

export class FixedClock implements ClockPort {
  current: Date;
  constructor(start: Date) {
    this.current = start;
  }
  now(): Date {
    return new Date(this.current.getTime());
  }
  advanceMs(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class InMemoryVisitorRepository implements VisitorRepositoryPort {
  readonly rows = new Map<string, VisitorRecord>();
  async create(input: { locale: VisitorRecord['preferredLocale']; at?: Date }): Promise<VisitorRecord> {
    const at = input.at ?? new Date();
    const record: VisitorRecord = {
      id: randomUUID(),
      preferredLocale: input.locale,
      profileConsentAt: null,
      consentRevokedAt: null,
      lastSeenAt: at,
      createdAt: at,
    };
    this.rows.set(record.id, record);
    return record;
  }
  async findById(id: string): Promise<VisitorRecord | null> {
    return this.rows.get(id) ?? null;
  }
  async touch(id: string, at: Date): Promise<void> {
    const row = this.rows.get(id);
    if (row) row.lastSeenAt = at;
  }
  async updateLocale(id: string, locale: VisitorRecord['preferredLocale'], at: Date): Promise<void> {
    const row = this.rows.get(id);
    if (row) {
      row.preferredLocale = locale;
      row.lastSeenAt = at;
    }
  }
  async setProfileConsent(id: string, granted: boolean, at: Date): Promise<VisitorRecord> {
    const row = this.rows.get(id);
    if (!row) throw new Error('visitor not found');
    if (granted) row.profileConsentAt = at;
    else row.consentRevokedAt = at;
    return row;
  }
}

export class InMemoryIdentityRepository implements IdentityRepositoryPort {
  readonly rows: IdentityRecord[] = [];
  async upsert(input: {
    visitorId: string;
    identityType: IdentityRecord['identityType'];
    identityHash: string;
    ciphertext: Buffer | null;
    verifiedAt: Date | null;
  }): Promise<IdentityRecord> {
    const existing = await this.findByHash(input.identityType, input.identityHash);
    if (existing) {
      existing.verifiedAt = input.verifiedAt;
      return existing;
    }
    const record: IdentityRecord = {
      id: randomUUID(),
      visitorId: input.visitorId,
      identityType: input.identityType,
      identityHash: input.identityHash,
      verifiedAt: input.verifiedAt,
      createdAt: new Date(),
    };
    this.rows.push(record);
    return record;
  }
  async findByHash(
    identityType: IdentityRecord['identityType'],
    identityHash: string,
  ): Promise<IdentityRecord | null> {
    return this.rows.find((row) => row.identityType === identityType && row.identityHash === identityHash) ?? null;
  }
  async listByVisitor(visitorId: string): Promise<IdentityRecord[]> {
    return this.rows.filter((row) => row.visitorId === visitorId);
  }
}

export class InMemoryProfileRepository implements ProfileRepositoryPort {
  readonly rows = new Map<string, ProfileRecord>();
  async get(visitorId: string): Promise<ProfileRecord | null> {
    return this.rows.get(visitorId) ?? null;
  }
  async upsert(input: {
    visitorId: string;
    routeText?: string | null;
    vehicleType?: string | null;
    priceBand?: ProfileRecord['priceBand'];
    visitFrequency?: string | null;
    preferences?: Record<string, unknown>;
    at: Date;
  }): Promise<ProfileRecord> {
    const record: ProfileRecord = {
      visitorId: input.visitorId,
      routeText: input.routeText ?? null,
      vehicleType: input.vehicleType ?? null,
      priceBand: input.priceBand ?? null,
      visitFrequency: input.visitFrequency ?? null,
      preferences: input.preferences ?? {},
      updatedAt: input.at,
    };
    this.rows.set(input.visitorId, record);
    return record;
  }
  async deidentify(input: { visitorId: string; at: Date }): Promise<ProfileRecord | null> {
    const existing = this.rows.get(input.visitorId);
    if (!existing) return null;
    const record: ProfileRecord = {
      visitorId: input.visitorId,
      routeText: null,
      vehicleType: null,
      priceBand: null,
      visitFrequency: null,
      preferences: {},
      updatedAt: input.at,
    };
    this.rows.set(input.visitorId, record);
    return record;
  }
}

export class InMemoryStaffUserRepository implements StaffUserRepositoryPort {
  readonly rows = new Map<string, StaffUserRecord>();
  seed(record: StaffUserRecord): void {
    this.rows.set(record.id, record);
  }
  async findByUsername(username: string): Promise<StaffUserRecord | null> {
    const lower = username.toLowerCase();
    return [...this.rows.values()].find((row) => row.username.toLowerCase() === lower) ?? null;
  }
  async findById(id: string): Promise<StaffUserRecord | null> {
    return this.rows.get(id) ?? null;
  }
  async recordLoginFailure(
    id: string,
    input: { failedLoginCount: number; lockedUntil: Date | null; at: Date },
  ): Promise<void> {
    const row = this.rows.get(id);
    if (!row) return;
    row.failedLoginCount = input.failedLoginCount;
    row.lockedUntil = input.lockedUntil;
    row.updatedAt = input.at;
  }
  async recordLoginSuccess(id: string, at: Date): Promise<void> {
    const row = this.rows.get(id);
    if (!row) return;
    row.failedLoginCount = 0;
    row.lockedUntil = null;
    row.updatedAt = at;
  }
  async updatePasswordHash(id: string, passwordHash: string, at: Date): Promise<void> {
    const row = this.rows.get(id);
    if (!row) return;
    row.passwordHash = passwordHash;
    row.updatedAt = at;
  }
}

export class InMemoryRefreshTokenRepository implements RefreshTokenRepositoryPort {
  readonly rows = new Map<string, StaffRefreshTokenRecord>();
  async insert(input: {
    staffUserId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<StaffRefreshTokenRecord> {
    const record: StaffRefreshTokenRecord = {
      id: randomUUID(),
      staffUserId: input.staffUserId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
      replacedById: null,
      createdAt: new Date(),
    };
    this.rows.set(record.id, record);
    return record;
  }
  async findByHash(tokenHash: string): Promise<StaffRefreshTokenRecord | null> {
    return [...this.rows.values()].find((row) => row.tokenHash === tokenHash) ?? null;
  }
  async revoke(id: string, at: Date): Promise<void> {
    const row = this.rows.get(id);
    if (row) row.revokedAt = at;
  }
  async markReplaced(id: string, replacedById: string): Promise<void> {
    const row = this.rows.get(id);
    if (row) row.replacedById = replacedById;
  }
  async rotate(input: {
    tokenHash: string;
    at: Date;
    nextTokenHash: string;
    nextExpiresAt: Date;
  }): Promise<RefreshRotationResult> {
    const record = [...this.rows.values()].find((row) => row.tokenHash === input.tokenHash) ?? null;
    if (!record || record.revokedAt !== null || record.expiresAt.getTime() <= input.at.getTime()) {
      if (record && record.revokedAt !== null) return { outcome: 'reused', existing: record };
      return { outcome: 'invalid' };
    }
    record.revokedAt = input.at;
    const created = await this.insert({
      staffUserId: record.staffUserId,
      tokenHash: input.nextTokenHash,
      expiresAt: input.nextExpiresAt,
    });
    record.replacedById = created.id;
    return { outcome: 'rotated', consumed: { ...record }, created };
  }
  async revokeActiveByStaff(staffUserId: string, at: Date): Promise<number> {
    let count = 0;
    for (const row of this.rows.values()) {
      if (row.staffUserId === staffUserId && row.revokedAt === null) {
        row.revokedAt = at;
        count += 1;
      }
    }
    return count;
  }
}

export class RecordingAuditRepository implements AuditRepositoryPort {
  readonly entries: AuditLogWrite[] = [];
  async append(entry: AuditLogWrite): Promise<void> {
    this.entries.push(entry);
  }
}

export function staffRecord(overrides: Partial<StaffUserRecord> = {}): StaffUserRecord {
  return {
    id: randomUUID(),
    merchantId: randomUUID(),
    username: 'demo-admin',
    passwordHash: '',
    role: 'merchant_admin',
    displayName: '示范商家管理员',
    totpSecretCiphertext: null,
    failedLoginCount: 0,
    lockedUntil: null,
    status: 'active',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}
