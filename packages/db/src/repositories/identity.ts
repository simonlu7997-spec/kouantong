import type { Kysely, Transaction } from 'kysely';
import type { Database, IdentityType } from '../types.ts';
import { toDate, type IdentityRecord, type ProfileRecord } from '../records.ts';

export type DbExecutor = Kysely<Database> | Transaction<Database>;

function mapIdentity(row: {
  id: string;
  visitor_id: string;
  identity_type: IdentityType;
  identity_hash: string;
  verified_at: Date | null;
  created_at: Date;
}): IdentityRecord {
  return {
    id: row.id,
    visitorId: row.visitor_id,
    identityType: row.identity_type,
    identityHash: row.identity_hash,
    verifiedAt: toDate(row.verified_at),
    createdAt: row.created_at,
  };
}

/**
 * user_identities 仓储：匿名 Cookie / 支付宝 / 手机号锚点。
 * 数据库只保存不可逆查询哈希 (identity_hash) 与密文 (identity_ciphertext)（§6.3 规则 8）。
 */
export class KyselyIdentityRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async upsert(input: {
    visitorId: string;
    identityType: IdentityType;
    identityHash: string;
    ciphertext: Buffer | null;
    verifiedAt: Date | null;
  }): Promise<IdentityRecord> {
    const row = await this.db
      .insertInto('user_identities')
      .values({
        visitor_id: input.visitorId,
        identity_type: input.identityType,
        identity_hash: input.identityHash,
        identity_ciphertext: input.ciphertext,
        verified_at: input.verifiedAt,
      })
      .onConflict((oc) =>
        oc.columns(['identity_type', 'identity_hash']).doUpdateSet({
          identity_ciphertext: input.ciphertext,
          verified_at: input.verifiedAt,
        }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapIdentity(row);
  }

  async findByHash(identityType: IdentityType, identityHash: string): Promise<IdentityRecord | null> {
    const row = await this.db
      .selectFrom('user_identities')
      .selectAll()
      .where('identity_type', '=', identityType)
      .where('identity_hash', '=', identityHash)
      .executeTakeFirst();
    return row ? mapIdentity(row) : null;
  }

  async listByVisitor(visitorId: string): Promise<IdentityRecord[]> {
    const rows = await this.db
      .selectFrom('user_identities')
      .selectAll()
      .where('visitor_id', '=', visitorId)
      .orderBy('created_at', 'asc')
      .execute();
    return rows.map(mapIdentity);
  }
}

function mapProfile(row: {
  visitor_id: string;
  route_text: string | null;
  vehicle_type: string | null;
  price_band: 'budget' | 'mid' | 'premium' | null;
  visit_frequency: string | null;
  preferences: unknown;
  updated_at: Date;
}): ProfileRecord {
  return {
    visitorId: row.visitor_id,
    routeText: row.route_text,
    vehicleType: row.vehicle_type,
    priceBand: row.price_band,
    visitFrequency: row.visit_frequency,
    preferences:
      row.preferences && typeof row.preferences === 'object' && !Array.isArray(row.preferences)
        ? (row.preferences as Record<string, unknown>)
        : {},
    updatedAt: row.updated_at,
  };
}

/** user_profiles 仓储（画像与偏好）。 */
export class KyselyProfileRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async get(visitorId: string): Promise<ProfileRecord | null> {
    const row = await this.db
      .selectFrom('user_profiles')
      .selectAll()
      .where('visitor_id', '=', visitorId)
      .executeTakeFirst();
    return row ? mapProfile(row) : null;
  }

  async upsert(input: {
    visitorId: string;
    routeText?: string | null;
    vehicleType?: string | null;
    priceBand?: 'budget' | 'mid' | 'premium' | null;
    visitFrequency?: string | null;
    preferences?: Record<string, unknown>;
    at: Date;
  }): Promise<ProfileRecord> {
    const row = await this.db
      .insertInto('user_profiles')
      .values({
        visitor_id: input.visitorId,
        route_text: input.routeText ?? null,
        vehicle_type: input.vehicleType ?? null,
        price_band: input.priceBand ?? null,
        visit_frequency: input.visitFrequency ?? null,
        preferences: input.preferences ?? {},
        updated_at: input.at,
      })
      .onConflict((oc) =>
        oc.column('visitor_id').doUpdateSet({
          route_text: input.routeText ?? null,
          vehicle_type: input.vehicleType ?? null,
          price_band: input.priceBand ?? null,
          visit_frequency: input.visitFrequency ?? null,
          preferences: input.preferences ?? {},
          updated_at: input.at,
        }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapProfile(row);
  }

  /**
   * 去标识化（ARCH_SPEC §2.4）：撤回同意后清空个人偏好字段，保留画像行。
   * 使用 UPDATE ... RETURNING 原子完成；行不存在时返回 null（不创建空行）。
   */
  async deidentify(input: { visitorId: string; at: Date }): Promise<ProfileRecord | null> {
    const row = await this.db
      .updateTable('user_profiles')
      .set({
        route_text: null,
        vehicle_type: null,
        price_band: null,
        visit_frequency: null,
        preferences: {},
        updated_at: input.at,
      })
      .where('visitor_id', '=', input.visitorId)
      .returningAll()
      .executeTakeFirst();
    return row ? mapProfile(row) : null;
  }
}
