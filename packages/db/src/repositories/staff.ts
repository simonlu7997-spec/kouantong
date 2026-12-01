import type { Kysely, Transaction } from 'kysely';
import type { Database, RecordStatus, StaffRole } from '../types.ts';
import { toDate, type StaffRefreshTokenRecord, type StaffUserRecord } from '../records.ts';

export type DbExecutor = Kysely<Database> | Transaction<Database>;

/** 原子旋转结果（与领域 Port 结构一致；不导入领域包，保持 db 层零领域依赖）。 */
export type RefreshRotationResult =
  | { outcome: 'rotated'; consumed: StaffRefreshTokenRecord; created: StaffRefreshTokenRecord }
  | { outcome: 'reused'; existing: StaffRefreshTokenRecord }
  | { outcome: 'invalid' };

/** 根连接（非事务）可自行开启事务；事务执行器已处于事务中，直接复用。 */
function isRootKysely(executor: DbExecutor): executor is Kysely<Database> {
  return (executor as { isTransaction?: boolean }).isTransaction !== true;
}

function mapStaff(row: {
  id: string;
  merchant_id: string | null;
  username: string;
  password_hash: string;
  role: StaffRole;
  display_name: string;
  totp_secret_ciphertext: Buffer | null;
  failed_login_count: number;
  locked_until: Date | null;
  status: RecordStatus;
  created_at: Date;
  updated_at: Date;
}): StaffUserRecord {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    username: row.username,
    passwordHash: row.password_hash,
    role: row.role,
    displayName: row.display_name,
    totpSecretCiphertext: row.totp_secret_ciphertext,
    failedLoginCount: row.failed_login_count,
    lockedUntil: toDate(row.locked_until),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRefreshToken(row: {
  id: string;
  staff_user_id: string;
  token_hash: string;
  expires_at: Date | string;
  revoked_at: Date | null;
  replaced_by_id: string | null;
  created_at: Date;
}): StaffRefreshTokenRecord {
  return {
    id: row.id,
    staffUserId: row.staff_user_id,
    tokenHash: row.token_hash,
    expiresAt: row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at),
    revokedAt: toDate(row.revoked_at),
    replacedById: row.replaced_by_id,
    createdAt: row.created_at,
  };
}

/** staff_users 仓储（员工账号与锁定计数）。 */
export class KyselyStaffUserRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async findByUsername(username: string): Promise<StaffUserRecord | null> {
    const row = await this.db
      .selectFrom('staff_users')
      .selectAll()
      .where('username', '=', username)
      .executeTakeFirst();
    return row ? mapStaff(row) : null;
  }

  async findById(id: string): Promise<StaffUserRecord | null> {
    const row = await this.db
      .selectFrom('staff_users')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? mapStaff(row) : null;
  }

  async create(input: {
    username: string;
    passwordHash: string;
    role: StaffRole;
    displayName: string;
    merchantId?: string | null;
    totpSecretCiphertext?: Buffer | null;
    status?: RecordStatus;
  }): Promise<StaffUserRecord> {
    const row = await this.db
      .insertInto('staff_users')
      .values({
        username: input.username,
        password_hash: input.passwordHash,
        role: input.role,
        display_name: input.displayName,
        merchant_id: input.merchantId ?? null,
        totp_secret_ciphertext: input.totpSecretCiphertext ?? null,
        status: input.status ?? 'active',
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapStaff(row);
  }

  async recordLoginFailure(
    id: string,
    input: { failedLoginCount: number; lockedUntil: Date | null; at: Date },
  ): Promise<void> {
    await this.db
      .updateTable('staff_users')
      .set({
        failed_login_count: input.failedLoginCount,
        locked_until: input.lockedUntil,
        updated_at: input.at,
      })
      .where('id', '=', id)
      .execute();
  }

  async recordLoginSuccess(id: string, at: Date): Promise<void> {
    await this.db
      .updateTable('staff_users')
      .set({ failed_login_count: 0, locked_until: null, updated_at: at })
      .where('id', '=', id)
      .execute();
  }

  async updatePasswordHash(id: string, passwordHash: string, at: Date): Promise<void> {
    await this.db
      .updateTable('staff_users')
      .set({ password_hash: passwordHash, updated_at: at })
      .where('id', '=', id)
      .execute();
  }

  /** 绑定/更新 TOTP 密钥密文（种子为演示超管启用 TOTP，或受控绑定流程使用）。 */
  async setTotpSecret(id: string, ciphertext: Buffer, at: Date): Promise<void> {
    await this.db
      .updateTable('staff_users')
      .set({ totp_secret_ciphertext: ciphertext, updated_at: at })
      .where('id', '=', id)
      .execute();
  }

  /** 前台在线心跳：最多每 2 分钟写一次，避免每个请求都落库。 */
  async touchLastSeen(id: string, at: Date): Promise<void> {
    const threshold = new Date(at.getTime() - 2 * 60_000);
    await this.db
      .updateTable('staff_users')
      .set({ last_seen_at: at })
      .where('id', '=', id)
      .where((eb) => eb.or([eb('last_seen_at', 'is', null), eb('last_seen_at', '<', threshold)]))
      .execute();
  }

  /** 该商家是否有近 N 分钟内活跃的前台账号（详情页 frontdeskLive）。 */
  async hasRecentlyActiveStaff(merchantId: string, since: Date): Promise<boolean> {
    const row = await this.db
      .selectFrom('staff_users')
      .select('id')
      .where('merchant_id', '=', merchantId)
      .where('status', '=', 'active')
      .where('last_seen_at', '>=', since)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }
}

/** staff_refresh_tokens 仓储（单次使用 + 旋转，ARCH_SPEC §7.4）。 */
export class KyselyRefreshTokenRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async insert(input: {
    staffUserId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<StaffRefreshTokenRecord> {
    const row = await this.db
      .insertInto('staff_refresh_tokens')
      .values({
        staff_user_id: input.staffUserId,
        token_hash: input.tokenHash,
        expires_at: input.expiresAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapRefreshToken(row);
  }

  async findByHash(tokenHash: string): Promise<StaffRefreshTokenRecord | null> {
    const row = await this.db
      .selectFrom('staff_refresh_tokens')
      .selectAll()
      .where('token_hash', '=', tokenHash)
      .executeTakeFirst();
    return row ? mapRefreshToken(row) : null;
  }

  async revoke(id: string, at: Date): Promise<void> {
    await this.db
      .updateTable('staff_refresh_tokens')
      .set({ revoked_at: at })
      .where('id', '=', id)
      .execute();
  }

  async markReplaced(id: string, replacedById: string): Promise<void> {
    await this.db
      .updateTable('staff_refresh_tokens')
      .set({ replaced_by_id: replacedById })
      .where('id', '=', id)
      .execute();
  }

  /**
   * 原子消费旧令牌并签发新令牌（ARCH_SPEC §7.4：单次令牌只能使用一次）。
   * 关键：`UPDATE ... WHERE revoked_at IS NULL RETURNING` 抢占旧令牌——并发重放同一 refresh 时
   * 仅有一个调用能更新到该行，其余得到 0 行并被判定为 reused；旋转与替换链在同一事务内完成。
   */
  async rotate(input: {
    tokenHash: string;
    at: Date;
    nextTokenHash: string;
    nextExpiresAt: Date;
  }): Promise<RefreshRotationResult> {
    const run = async (exec: DbExecutor): Promise<RefreshRotationResult> => {
      const consumedRow = (
        await exec
          .updateTable('staff_refresh_tokens')
          .set({ revoked_at: input.at })
          .where('token_hash', '=', input.tokenHash)
          .where('revoked_at', 'is', null)
          .where('expires_at', '>', input.at)
          .returningAll()
          .execute()
      )[0];
      if (!consumedRow) {
        const existingRow = await exec
          .selectFrom('staff_refresh_tokens')
          .selectAll()
          .where('token_hash', '=', input.tokenHash)
          .executeTakeFirst();
        if (existingRow && existingRow.revoked_at !== null) {
          return { outcome: 'reused', existing: mapRefreshToken(existingRow) };
        }
        return { outcome: 'invalid' };
      }
      const createdRow = await exec
        .insertInto('staff_refresh_tokens')
        .values({
          staff_user_id: consumedRow.staff_user_id,
          token_hash: input.nextTokenHash,
          expires_at: input.nextExpiresAt,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await exec
        .updateTable('staff_refresh_tokens')
        .set({ replaced_by_id: createdRow.id })
        .where('id', '=', consumedRow.id)
        .execute();
      return {
        outcome: 'rotated',
        consumed: mapRefreshToken(consumedRow),
        created: mapRefreshToken(createdRow),
      };
    };
    if (isRootKysely(this.db)) {
      return this.db.transaction().execute(run);
    }
    return run(this.db);
  }

  /** 撤销某员工全部未撤销的刷新令牌（重放检测后的整族吊销）。 */
  async revokeActiveByStaff(staffUserId: string, at: Date): Promise<number> {
    const result = await this.db
      .updateTable('staff_refresh_tokens')
      .set({ revoked_at: at })
      .where('staff_user_id', '=', staffUserId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }
}
