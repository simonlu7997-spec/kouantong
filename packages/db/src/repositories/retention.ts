/**
 * @ktt/db / repositories / retention —— 保留期批量清理（P2-7）。
 *
 * 每类表用「子查询 LIMIT + DELETE ... RETURNING」做批量上限删除，可重复执行（幂等）且返回删除行数，
 * 便于任务把结果写入日志/指标进行审计。
 *
 * 说明（P2-7 子项，用户决策=归档）：conversations 被 leads / shopping_requests 以非级联外键引用，
 * 这些过期对话不删除、不置空外键（保留业务可追溯性），而是标记 archived_at 归档；
 * 仅「无任何引用」且已过保留期的对话才被删除（DELETE 仍受原外键保护）。
 */
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from '../types.ts';

export type DbExecutor = Kysely<Database> | Transaction<Database>;

export interface RetentionSweepInput {
  now: Date;
  /** 单表单次删除上限（批量上限，避免长事务/锁膨胀）。 */
  batchLimit: number;
  /** 对话保留天数（ARCH_SPEC §2.4 CONVERSATION_LOG_RETENTION_DAYS）。 */
  conversationRetentionDays: number;
  /** 审计保留年数（ARCH_SPEC §2.4 AUDIT_RETENTION_YEARS）。 */
  auditRetentionYears: number;
  /** 已发布 outbox 事件保留天数。 */
  outboxRetentionDays: number;
}

export interface RetentionSweepResult {
  idempotencyKeys: number;
  refreshTokens: number;
  shoppingQuotes: number;
  outboxEvents: number;
  /** 删除的无引用过期对话数。 */
  conversations: number;
  /** 归档的被引用过期对话数（P2-7 子项）。 */
  conversationsArchived: number;
  /** 归档对话中被清除正文的消息数（P1-2）。 */
  archivedMessagesPurged: number;
  /** 归档对话中被清空槽位的会话数（P1-2）。 */
  archivedSlotsCleared: number;
  auditLogs: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export class KyselyRetentionRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async sweep(input: RetentionSweepInput): Promise<RetentionSweepResult> {
    const limit = Math.max(1, Math.floor(input.batchLimit));
    const now = input.now;
    const conversationCutoff = new Date(now.getTime() - input.conversationRetentionDays * DAY_MS);
    const auditCutoff = new Date(now.getTime() - input.auditRetentionYears * 365 * DAY_MS);
    const outboxCutoff = new Date(now.getTime() - input.outboxRetentionDays * DAY_MS);

    const idempotencyKeys = await this.count(sql`
      DELETE FROM idempotency_keys k
       USING (SELECT scope, idempotency_key FROM idempotency_keys WHERE expires_at < ${now} LIMIT ${limit}) e
       WHERE k.scope = e.scope AND k.idempotency_key = e.idempotency_key
      RETURNING 1
    `);

    const refreshTokens = await this.count(sql`
      DELETE FROM staff_refresh_tokens
       WHERE id IN (SELECT id FROM staff_refresh_tokens WHERE expires_at < ${now} LIMIT ${limit})
      RETURNING id
    `);

    const shoppingQuotes = await this.count(sql`
      DELETE FROM shopping_quotes
       WHERE id IN (SELECT id FROM shopping_quotes WHERE expires_at < ${now} LIMIT ${limit})
      RETURNING id
    `);

    const outboxEvents = await this.count(sql`
      DELETE FROM outbox_events
       WHERE id IN (
         SELECT id FROM outbox_events WHERE published_at IS NOT NULL AND published_at < ${outboxCutoff} LIMIT ${limit}
       )
      RETURNING id
    `);

    // P2-7 子项：被 leads / shopping_requests 引用的过期对话 → 归档（保留外键与线索可追溯性）。
    const conversationsArchived = await this.count(sql`
      UPDATE conversations c
         SET archived_at = ${now}, updated_at = ${now}
       WHERE c.id IN (
         SELECT c2.id FROM conversations c2
          WHERE c2.started_at < ${conversationCutoff}
            AND c2.archived_at IS NULL
            AND (
              EXISTS (SELECT 1 FROM leads l WHERE l.conversation_id = c2.id)
              OR EXISTS (SELECT 1 FROM shopping_requests s WHERE s.conversation_id = c2.id)
            )
          LIMIT ${limit}
       )
      RETURNING c.id
    `);

    // P1-2：归档只保留可追溯的外键与意图，正文与槽位必须随保留期清除。
    // 旧实现只置 archived_at，消息正文（含未完全脱敏的 PII）实际永久留存。
    const archivedMessagesPurged = await this.count(sql`
      DELETE FROM conversation_messages
       WHERE id IN (
         SELECT m.id FROM conversation_messages m
           JOIN conversations c ON c.id = m.conversation_id
          WHERE c.archived_at IS NOT NULL
            AND c.started_at < ${conversationCutoff}
          LIMIT ${limit}
       )
      RETURNING id
    `);

    const archivedSlotsCleared = await this.count(sql`
      UPDATE conversations c
         SET slot_values = '{}'::jsonb, updated_at = ${now}
       WHERE c.id IN (
         SELECT c2.id FROM conversations c2
          WHERE c2.archived_at IS NOT NULL
            AND c2.started_at < ${conversationCutoff}
            AND c2.slot_values <> '{}'::jsonb
          LIMIT ${limit}
       )
      RETURNING c.id
    `);

    const conversations = await this.count(sql`
      DELETE FROM conversations
       WHERE id IN (
         SELECT c.id FROM conversations c
          WHERE c.started_at < ${conversationCutoff}
            AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.conversation_id = c.id)
            AND NOT EXISTS (SELECT 1 FROM shopping_requests s WHERE s.conversation_id = c.id)
          LIMIT ${limit}
       )
      RETURNING id
    `);

    const auditLogs = await this.count(sql`
      DELETE FROM audit_logs
       WHERE id IN (SELECT id FROM audit_logs WHERE created_at < ${auditCutoff} LIMIT ${limit})
      RETURNING id
    `);

    return {
      idempotencyKeys,
      refreshTokens,
      shoppingQuotes,
      outboxEvents,
      conversations,
      conversationsArchived,
      archivedMessagesPurged,
      archivedSlotsCleared,
      auditLogs,
    };
  }

  private async count(statement: ReturnType<typeof sql>): Promise<number> {
    const result = await statement.execute(this.db as never);
    return Array.isArray(result.rows) ? result.rows.length : 0;
  }
}
