import { sql, type Kysely, type Transaction } from 'kysely';
import type { AppLocale, Database } from '../types.ts';
import { toDate, type VisitorRecord } from '../records.ts';

export type DbExecutor = Kysely<Database> | Transaction<Database>;

function mapVisitor(row: {
  id: string;
  preferred_locale: AppLocale;
  profile_consent_at: Date | null;
  consent_revoked_at: Date | null;
  last_seen_at: Date;
  created_at: Date;
}): VisitorRecord {
  return {
    id: row.id,
    preferredLocale: row.preferred_locale,
    profileConsentAt: toDate(row.profile_consent_at),
    consentRevokedAt: toDate(row.consent_revoked_at),
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
  };
}

/** visitors 仓储（ARCH_SPEC §6.1：C 端统一主体）。 */
export class KyselyVisitorRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: { locale: AppLocale; at?: Date }): Promise<VisitorRecord> {
    const at = input.at ?? new Date();
    const row = await this.db
      .insertInto('visitors')
      .values({
        preferred_locale: input.locale,
        last_seen_at: at,
        created_at: at,
        updated_at: at,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapVisitor(row);
  }

  async findById(id: string): Promise<VisitorRecord | null> {
    const row = await this.db
      .selectFrom('visitors')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? mapVisitor(row) : null;
  }

  async touch(id: string, at: Date): Promise<void> {
    await this.db
      .updateTable('visitors')
      .set({ last_seen_at: at, updated_at: at })
      .where('id', '=', id)
      .execute();
  }

  async updateLocale(id: string, locale: AppLocale, at: Date): Promise<void> {
    await this.db
      .updateTable('visitors')
      .set({ preferred_locale: locale, updated_at: at })
      .where('id', '=', id)
      .execute();
  }

  async setProfileConsent(id: string, granted: boolean, at: Date): Promise<VisitorRecord> {
    const row = await this.db
      .updateTable('visitors')
      .set(
        granted
          ? { profile_consent_at: at, consent_revoked_at: null, updated_at: at }
          : { consent_revoked_at: at, updated_at: at },
      )
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapVisitor(row);
  }

  /** 清理长期未活跃的匿名访客（保留策略任务使用；此处仅提供骨架）。 */
  async countCreatedSince(since: Date): Promise<number> {
    const row = await this.db
      .selectFrom('visitors')
      .select(sql<number>`count(*)::int`.as('count'))
      .where('created_at', '>=', since)
      .executeTakeFirstOrThrow();
    return row.count;
  }
}
