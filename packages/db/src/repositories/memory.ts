/**
 * 记忆仓储（ARCH_SPEC §6.2 / §7.8；任务 28 阶段 1 + 任务 29 阶段 2）。
 *
 * 阶段 1（Memory Gate 1）不新增 DDL：L2 摘要读取降级为空集合。
 * 阶段 2（Memory Gate 2，本文件扩展）：
 *  - \`profile_memory_facts\` 由 migration 202610131700 原样落地（§6 第 643–687 行）；
 *    本仓储提供画像事实的写入 / 查询 / 冲突覆盖 / 纠正 / 删除 / 撤回清理；
 *  - \`conversation_memory_summaries\` 仍由任务 30 迁移：撤回清理对其「缺表安全」，
 *    表不存在时返回 0，绝不因缺表报错阻断对话。
 *
 * 一致性：normalized_hash = sha256(fact_key + \0 + canonicalJson(fact_value))，
 * 与索引 idx_profile_memory_fact_active 的 (visitor_id, fact_key, normalized_hash) 组合配合去重。
 */
import { createHash } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type {
  AppLocale,
  Database,
  MemoryFactKey,
  MemoryFactSourceType,
  MemoryFactStatus,
} from '../types.ts';

export type DbExecutor = Kysely<Database> | Transaction<Database>;

/** conversation_memory_summaries 记录（阶段 1 结构化类型占位；字段名对齐 §6.2 DDL）。 */
export interface MemorySummaryRecord {
  id: string;
  intent: string | null;
  locale: AppLocale;
  text: string;
  structured: Record<string, unknown>;
  expiresAt: string;
}

export interface ListActiveMemorySummariesInput {
  visitorId: string;
  intent?: string;
  locale: AppLocale;
  limit: number;
  now: string;
}

/**
 * L2 摘要检索仓储（阶段 1 恒返回空集合；不导入领域包，仅结构化满足其 Port）。
 * 阶段 2 追加「撤回清理」能力：表未迁移前缺表安全（42P01 → 0）。
 */
export class KyselyConversationMemorySummaryRepository {
  readonly db: DbExecutor | null;

  constructor(db?: DbExecutor) {
    this.db = db ?? null;
  }

  /**
   * L2 检索（任务 30 / Memory Gate 3）：只读 status='active' 且未过期，
   * 且按当前意图的 intent_tags 匹配（无意图 → 零命中，绝不返回跨意图摘要）。
   * 排序 expires_at DESC；limit 由领域层限制（每轮最多 2 条）。
   */
  async listActive(input: ListActiveMemorySummariesInput): Promise<MemorySummaryRecord[]> {
    if (!this.db) return [];
    if (!input.intent) return [];
    const rows = await sql<{
      id: string;
      summary_locale: AppLocale;
      summary_text: string | null;
      summary_structured: Record<string, unknown> | null;
      intent_tags: string[] | null;
      expires_at: Date | string;
    }>`
      SELECT id, summary_locale, summary_text, summary_structured, intent_tags, expires_at
        FROM conversation_memory_summaries
       WHERE visitor_id = ${input.visitorId}
         AND status = 'active'
         AND expires_at > ${input.now}::timestamptz
         AND summary_locale = ${input.locale}
         AND intent_tags @> ARRAY[${input.intent}]::text[]
       ORDER BY expires_at DESC, created_at DESC
       LIMIT ${input.limit}
    `.execute(this.db);
    return rows.rows
      .filter((row) => typeof row.summary_text === 'string' && row.summary_text.trim().length > 0)
      .map((row) => ({
        id: row.id,
        intent: Array.isArray(row.intent_tags) ? (row.intent_tags[0] ?? null) : null,
        locale: row.summary_locale,
        text: row.summary_text as string,
        structured: row.summary_structured ?? {},
        expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
      }));
  }

  /** 既有摘要增量状态（单会话单行；不存在返回 null）。 */
  async getSourceState(
    conversationId: string,
  ): Promise<{ sourceLastMessageId: string | null; sourceMessageCount: number } | null> {
    if (!this.db) return null;
    const rows = await sql<{ source_last_message_id: string | null; source_message_count: number }>`
      SELECT source_last_message_id, source_message_count
        FROM conversation_memory_summaries
       WHERE conversation_id = ${conversationId}
       LIMIT 1
    `.execute(this.db);
    const row = rows.rows[0];
    if (!row) return null;
    return {
      sourceLastMessageId: row.source_last_message_id ?? null,
      sourceMessageCount: Number(row.source_message_count ?? 0),
    };
  }

  /**
   * 待摘要会话扫描（任务 30 调度补齐，2026-11-09）：找出「有新消息需要增量摘要」的会话。
   *
   * 选取条件（全部在 SQL 内判定，避免 JS 端时间戳精度往返）：
   *  - 访客画像同意有效（撤回严格优先，与 loadSource 同构）；
   *  - 会话未归档；
   *  - 摘要行不存在，或 status='active'（用户已删除/被取代的摘要**绝不重新生成**，尊重删除语义）；
   *  - 存在 source_last_message_id 之后的新增 user/assistant 消息；
   *  - 会话内有效消息数 ≥ 2（避免单条消息即触发一次模型调用）。
   *
   * 只返回会话 id（不含正文），供扫描 handler 逐会话入队增量摘要。
   */
  async listPendingConversations(input: { limit: number }): Promise<string[]> {
    if (!this.db) return [];
    const limit = Math.max(1, Math.min(500, Math.trunc(input.limit)));
    const rows = await sql<{ conversation_id: string }>`
      SELECT c.id AS conversation_id
        FROM conversations c
        JOIN visitors v ON v.id = c.visitor_id
        LEFT JOIN conversation_memory_summaries s ON s.conversation_id = c.id
       WHERE c.archived_at IS NULL
         AND v.profile_consent_at IS NOT NULL
         AND (v.consent_revoked_at IS NULL OR v.profile_consent_at > v.consent_revoked_at)
         AND (s.id IS NULL OR s.status = 'active')
         AND EXISTS (
               SELECT 1 FROM conversation_messages m
                WHERE m.conversation_id = c.id
                  AND m.role IN ('user', 'assistant')
                  AND (
                    s.source_last_message_id IS NULL
                    OR m.created_at > COALESCE(
                         (SELECT a.created_at FROM conversation_messages a WHERE a.id = s.source_last_message_id),
                         '-infinity'::timestamptz
                       )
                  )
             )
         AND (
               SELECT count(*) FROM conversation_messages m2
                WHERE m2.conversation_id = c.id AND m2.role IN ('user', 'assistant')
             ) >= 2
       ORDER BY c.updated_at DESC
       LIMIT ${limit}
    `.execute(this.db);
    return rows.rows.map((row) => row.conversation_id);
  }

  /**
   * 加载会话增量源：会话 + 访客同意事实 + 自 sinceMessageId 之后的新增 user/assistant 消息。
   * 仅返回已脱敏 content_text（入库前已完成 DLP）。会话不存在返回 null。
   */
  async loadSource(input: {
    conversationId: string;
    sinceMessageId: string | null;
  }): Promise<{
    visitorId: string;
    locale: AppLocale;
    consentActive: boolean;
    lastMessageId: string | null;
    messageCount: number;
    messages: Array<{ id: string; role: string; text: string }>;
  } | null> {
    if (!this.db) return null;
    const head = await sql<{
      visitor_id: string;
      locale: AppLocale;
      profile_consent_at: Date | null;
      consent_revoked_at: Date | null;
    }>`
      SELECT c.visitor_id, c.locale, v.profile_consent_at, v.consent_revoked_at
        FROM conversations c
        JOIN visitors v ON v.id = c.visitor_id
       WHERE c.id = ${input.conversationId}
       LIMIT 1
    `.execute(this.db);
    const conversation = head.rows[0];
    if (!conversation) return null;

    // 撤回严格优先于任何历史同意（§2.4 / §6.1）。
    const consentActive =
      conversation.profile_consent_at !== null &&
      (conversation.consent_revoked_at === null ||
        new Date(conversation.profile_consent_at).getTime() >
          new Date(conversation.consent_revoked_at).getTime());

    // 增量窗口比较必须在 SQL 内完成：锚点时间戳为微秒精度，经 JS Date（毫秒）往返会截断，
    // 导致「作为锚点的最后一条消息」被误判为新增。锚点缺失时退回全量（-infinity）。
    const messages = await sql<{ id: string; role: string; content_text: string }>`
      SELECT id, role, content_text
        FROM conversation_messages m
       WHERE m.conversation_id = ${input.conversationId}
         AND m.role IN ('user', 'assistant')
         AND (
           ${input.sinceMessageId}::uuid IS NULL
           OR m.created_at > COALESCE(
                (SELECT a.created_at FROM conversation_messages a WHERE a.id = ${input.sinceMessageId}),
                '-infinity'::timestamptz
              )
         )
       ORDER BY m.created_at ASC, m.id ASC
       LIMIT 200
    `.execute(this.db);

    const rows = messages.rows.filter((row) => typeof row.content_text === 'string');
    return {
      visitorId: conversation.visitor_id,
      locale: conversation.locale,
      consentActive,
      lastMessageId: rows.length > 0 ? rows[rows.length - 1]!.id : null,
      messageCount: rows.length,
      messages: rows.map((row) => ({ id: row.id, role: row.role, text: row.content_text })),
    };
  }

  /**
   * 幂等 upsert（唯一索引 idx_conversation_memory_summary_conversation）：
   * 同会话已存在则更新为 active 并刷新 180 天窗口（created_at = at，expires_at = at + 180 days，
   * 满足 CHECK），绝不插入第二条。返回是否新建（xmax = 0 判定 INSERT）。
   */
  async upsertSummary(input: {
    conversationId: string;
    visitorId: string;
    locale: AppLocale;
    text: string;
    structured: Record<string, unknown>;
    intentTags: string[];
    sourceLastMessageId: string | null;
    sourceMessageCount: number;
    modelName: string | null;
    promptTokens: number | null;
    completionTokens: number | null;
    at: Date;
  }): Promise<{ created: boolean }> {
    if (!this.db) throw new Error('conversation_memory_summaries_store_unavailable');
    const result = await sql<{ inserted: boolean }>`
      INSERT INTO conversation_memory_summaries (
        visitor_id, conversation_id, summary_locale, summary_text, summary_structured, intent_tags,
        source_last_message_id, source_message_count, model_name, prompt_tokens, completion_tokens,
        status, deleted_at, created_at, updated_at, expires_at
      ) VALUES (
        ${input.visitorId}, ${input.conversationId}, ${input.locale}, ${input.text},
        ${JSON.stringify(input.structured)}::jsonb, ${input.intentTags}::text[],
        ${input.sourceLastMessageId}, ${input.sourceMessageCount}, ${input.modelName},
        ${input.promptTokens}, ${input.completionTokens},
        'active', NULL, ${input.at}::timestamptz, ${input.at}::timestamptz,
        ${input.at}::timestamptz + interval '180 days'
      )
      ON CONFLICT (conversation_id) DO UPDATE SET
        visitor_id = EXCLUDED.visitor_id,
        summary_locale = EXCLUDED.summary_locale,
        summary_text = EXCLUDED.summary_text,
        summary_structured = EXCLUDED.summary_structured,
        intent_tags = EXCLUDED.intent_tags,
        source_last_message_id = EXCLUDED.source_last_message_id,
        source_message_count = EXCLUDED.source_message_count,
        model_name = EXCLUDED.model_name,
        prompt_tokens = EXCLUDED.prompt_tokens,
        completion_tokens = EXCLUDED.completion_tokens,
        status = 'active',
        deleted_at = NULL,
        updated_at = EXCLUDED.updated_at,
        created_at = EXCLUDED.created_at,
        expires_at = EXCLUDED.expires_at
      RETURNING (xmax = 0) AS inserted
    `.execute(this.db);
    return { created: result.rows[0]?.inserted === true };
  }

  /**
   * 固定 180 天过期清理（批量上限 + 幂等）：置 status='deleted' 并清空
   * summary_text / summary_structured / intent_tags / source_last_message_id，写 deleted_at。
   * 返回本次清理条数（重复执行为 0）。
   */
  async sweepExpired(input: { now: Date; batchLimit: number }): Promise<{ expiredSummaries: number }> {
    if (!this.db) return { expiredSummaries: 0 };
    const limit = Math.max(1, Math.floor(input.batchLimit));
    const result = await sql<{ id: string }>`
      WITH expired AS (
        SELECT id FROM conversation_memory_summaries
         WHERE status = 'active' AND expires_at <= ${input.now}::timestamptz
         ORDER BY expires_at ASC
         LIMIT ${limit}
      )
      UPDATE conversation_memory_summaries s
         SET status = 'deleted',
             summary_text = NULL,
             summary_structured = '{}'::jsonb,
             intent_tags = ARRAY[]::text[],
             source_last_message_id = NULL,
             deleted_at = ${input.now}::timestamptz,
             updated_at = ${input.now}::timestamptz
        FROM expired
       WHERE s.id = expired.id
      RETURNING s.id
    `.execute(this.db);
    return { expiredSummaries: result.rows.length };
  }

  /**
   * 撤回同意清理（§4 第 1044 行 / §6 第 1053 行）：删除该访客的全部摘要
   * （去标识化失败时物理删除，二者均不继续个性化使用）。
   * 表尚未迁移（阶段 3）时安全返回 0，绝不抛错。
   */
  async deleteAllForVisitor(input: { visitorId: string; at: Date }): Promise<number> {
    if (!this.db) return 0;
    try {
      const result = await sql<{ count: string }>`
        WITH removed AS (
          DELETE FROM conversation_memory_summaries WHERE visitor_id = ${input.visitorId} RETURNING id
        )
        SELECT count(*)::text AS count FROM removed
      `.execute(this.db);
      return Number(result.rows[0]?.count ?? '0');
    } catch (error) {
      const code = (error as { code?: string }).code;
      // 42P01 = undefined_table：阶段 3 之前摘要表不存在，属预期降级。
      if (code === '42P01') return 0;
      throw error;
    }
  }
}

// ── 画像事实（profile_memory_facts；任务 29 / Memory Gate 2）───────────────────

export interface ProfileMemoryFactRecord {
  id: string;
  visitorId: string;
  factKey: MemoryFactKey;
  factValue: unknown;
  valueLocale: AppLocale | null;
  normalizedHash: string;
  sourceType: MemoryFactSourceType;
  sourceMessageId: string | null;
  sourceEntityType: string | null;
  sourceEntityId: string | null;
  confidence: number;
  status: MemoryFactStatus;
  observedAt: Date;
  confirmedAt: Date | null;
  expiresAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface InsertProfileMemoryFactInput {
  visitorId: string;
  factKey: MemoryFactKey;
  factValue: unknown;
  valueLocale?: AppLocale | null;
  sourceType: MemoryFactSourceType;
  sourceMessageId?: string | null;
  sourceEntityType?: string | null;
  sourceEntityId?: string | null;
  confidence: number;
  status: 'candidate' | 'active';
  observedAt: Date;
  confirmedAt?: Date | null;
  expiresAt?: Date | null;
  at: Date;
}

export interface ListProfileMemoryFactsInput {
  visitorId: string;
  /** 'fact' 查询画像事实；'summary' 由调用方处理（本仓储只负责事实）。 */
  factKey?: MemoryFactKey;
  statuses?: readonly MemoryFactStatus[];
  /** 剩余可取条数（由领域层换算分页）。 */
  limit: number;
  /** 键集游标：仅返回 (created_at, id) 小于该位置的记录。 */
  cursor?: { createdAt: Date; id: string } | null;
}

/** 规范化 JSON（递归排序键），保证同一语义值有稳定哈希。 */
export function canonicalJson(value: unknown): string {
  const sort = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(sort);
    if (input !== null && typeof input === 'object') {
      const source = input as Record<string, unknown>;
      const result: Record<string, unknown> = {};
      for (const key of Object.keys(source).sort()) result[key] = sort(source[key]);
      return result;
    }
    return input;
  };
  return JSON.stringify(sort(value));
}

/** 画像事实归一哈希（char(64)）：fact_key + 值规范形。 */
export function profileMemoryFactHash(factKey: string, factValue: unknown): string {
  return createHash('sha256').update(factKey + '\u0000' + canonicalJson(factValue)).digest('hex');
}

function toDateOrNull(value: Date | string | null): Date | null {
  if (value === null) return null;
  return value instanceof Date ? value : new Date(value);
}

function mapFact(row: {
  id: string;
  visitor_id: string;
  fact_key: MemoryFactKey;
  fact_value: unknown;
  value_locale: AppLocale | null;
  normalized_hash: string | null;
  source_type: MemoryFactSourceType;
  source_message_id: string | null;
  source_entity_type: string | null;
  source_entity_id: string | null;
  confidence: string | number;
  status: MemoryFactStatus;
  observed_at: Date | string;
  confirmed_at: Date | string | null;
  expires_at: Date | string | null;
  deleted_at: Date | string | null;
  created_at: Date;
  updated_at: Date;
}): ProfileMemoryFactRecord {
  return {
    id: row.id,
    visitorId: row.visitor_id,
    factKey: row.fact_key,
    factValue: row.fact_value,
    valueLocale: row.value_locale,
    normalizedHash: row.normalized_hash ?? '',
    sourceType: row.source_type,
    sourceMessageId: row.source_message_id,
    sourceEntityType: row.source_entity_type,
    sourceEntityId: row.source_entity_id,
    confidence: Number(row.confidence),
    status: row.status,
    observedAt: new Date(row.observed_at),
    confirmedAt: toDateOrNull(row.confirmed_at),
    expiresAt: toDateOrNull(row.expires_at),
    deletedAt: toDateOrNull(row.deleted_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * profile_memory_facts 仓储（ARCH_SPEC §6 第 643–687 行冻结 DDL）。
 *
 * 写入不变量（由 DDL CHECK 强制，仓储层主动满足）：
 *  - source_type='explicit_message' 必须携带 source_message_id；
 *  - status='deleted' 必须清空 fact_value / normalized_hash / source_* 且写 deleted_at；
 *  - 唯一索引只约束 status IN ('candidate','active')，被覆盖的历史行以 superseded 留痕。
 */
export class KyselyProfileMemoryFactRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async insert(input: InsertProfileMemoryFactInput): Promise<ProfileMemoryFactRecord> {
    const row = await this.db
      .insertInto('profile_memory_facts')
      .values({
        visitor_id: input.visitorId,
        fact_key: input.factKey,
        // jsonb 参数必须显式序列化：pg 对 string 原样透传（'mid' 不是合法 JSON，需 '"mid"'）。
        fact_value: JSON.stringify(input.factValue),
        value_locale: input.valueLocale ?? null,
        normalized_hash: profileMemoryFactHash(input.factKey, input.factValue),
        source_type: input.sourceType,
        source_message_id: input.sourceMessageId ?? null,
        source_entity_type: input.sourceEntityType ?? null,
        source_entity_id: input.sourceEntityId ?? null,
        confidence: input.confidence,
        status: input.status,
        observed_at: input.observedAt,
        confirmed_at: input.confirmedAt ?? null,
        expires_at: input.expiresAt ?? null,
        updated_at: input.at,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapFact(row);
  }

  async findById(id: string): Promise<ProfileMemoryFactRecord | null> {
    const row = await this.db
      .selectFrom('profile_memory_facts')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? mapFact(row) : null;
  }

  /** 同 (visitor_id, fact_key) 的候选/生效/争议事实（冲突判定输入）。 */
  async listLiveByKey(input: { visitorId: string; factKey: MemoryFactKey }): Promise<ProfileMemoryFactRecord[]> {
    const rows = await this.db
      .selectFrom('profile_memory_facts')
      .selectAll()
      .where('visitor_id', '=', input.visitorId)
      .where('fact_key', '=', input.factKey)
      .where('status', 'in', ['candidate', 'active', 'disputed'])
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map(mapFact);
  }

  /** 高置信度事实落地前的冲突覆盖：同 fact_key 的候选/生效事实全部置为 superseded（留痕）。 */
  async supersedeLiveByKey(input: {
    visitorId: string;
    factKey: MemoryFactKey;
    at: Date;
  }): Promise<number> {
    const result = await this.db
      .updateTable('profile_memory_facts')
      .set({ status: 'superseded', updated_at: input.at })
      .where('visitor_id', '=', input.visitorId)
      .where('fact_key', '=', input.factKey)
      .where('status', 'in', ['candidate', 'active', 'disputed'])
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0);
  }

  /** 纠正确认（候选 → 生效，人工来源）：更新值与状态，符合 DDL 不变量。 */
  async correct(input: {
    id: string;
    factValue: unknown;
    valueLocale?: AppLocale | null;
    confidence: number;
    confirmed: boolean;
    at: Date;
  }): Promise<ProfileMemoryFactRecord | null> {
    const current = await this.db
      .selectFrom('profile_memory_facts')
      .select(['fact_key'])
      .where('id', '=', input.id)
      .where('status', '<>', 'deleted')
      .executeTakeFirst();
    if (!current) return null;
    const row = await this.db
      .updateTable('profile_memory_facts')
      .set({
        fact_value: JSON.stringify(input.factValue),
        normalized_hash: profileMemoryFactHash(current.fact_key, input.factValue),
        value_locale: input.valueLocale ?? null,
        source_type: 'operator_correction',
        confidence: input.confidence,
        status: 'active',
        confirmed_at: input.confirmed ? input.at : null,
        updated_at: input.at,
      })
      .where('id', '=', input.id)
      .where('status', '<>', 'deleted')
      .returningAll()
      .executeTakeFirst();
    return row ? mapFact(row) : null;
  }

  /** 软删除（满足 DDL 的 deleted 分支 CHECK）：清空值/来源，写 deleted_at 留痕。 */
  async softDelete(input: { id: string; at: Date }): Promise<ProfileMemoryFactRecord | null> {
    const row = await this.db
      .updateTable('profile_memory_facts')
      .set({
        status: 'deleted',
        fact_value: null,
        normalized_hash: null,
        source_message_id: null,
        source_entity_type: null,
        source_entity_id: null,
        deleted_at: input.at,
        updated_at: input.at,
      })
      .where('id', '=', input.id)
      .returningAll()
      .executeTakeFirst();
    return row ? mapFact(row) : null;
  }

  /**
   * 访客画像事实检索（GET /me/memories，仅当前访客）：键集分页，按 (created_at, id) 降序。
   */
  async listForVisitor(input: ListProfileMemoryFactsInput): Promise<ProfileMemoryFactRecord[]> {
    let query = this.db
      .selectFrom('profile_memory_facts')
      .selectAll()
      .where('visitor_id', '=', input.visitorId)
      .where('status', '<>', 'deleted');
    if (input.factKey) query = query.where('fact_key', '=', input.factKey);
    if (input.statuses && input.statuses.length > 0) {
      query = query.where('status', 'in', [...input.statuses]);
    }
    if (input.cursor) {
      query = query.where((eb) =>
        eb.or([
          eb('created_at', '<', input.cursor!.createdAt),
          eb.and([eb('created_at', '=', input.cursor!.createdAt), eb('id', '<', input.cursor!.id)]),
        ]),
      );
    }
    const rows = await query
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(input.limit)
      .execute();
    return rows.map(mapFact);
  }

  /**
   * 撤回同意清理（§4 第 1044 行）：同步使检索零命中（同意门控先行，见 ConversationMemoryGate）
   * 后清空该访客全部画像事实值；调用方在同一步写审计。
   */
  async purgeByVisitor(input: { visitorId: string; at: Date }): Promise<number> {
    const result = await this.db
      .updateTable('profile_memory_facts')
      .set({
        status: 'deleted',
        fact_value: null,
        normalized_hash: null,
        source_message_id: null,
        source_entity_type: null,
        source_entity_id: null,
        deleted_at: input.at,
        updated_at: input.at,
      })
      .where('visitor_id', '=', input.visitorId)
      .where('status', '<>', 'deleted')
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0);
  }
}
