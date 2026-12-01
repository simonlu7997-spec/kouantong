/**
 * @ktt/db / repositories / conversation —— 会话、消息与意图事件的 Kysely 实现（Task 18 / §6）。
 * 本文件不导入任何领域包：以结构化类型满足 @ktt/domain-conversation 的 Port（ARCH_SPEC §4.3 规则 4）。
 */
import { sql } from 'kysely';
import type { DbExecutor } from './staff.ts';
import { toJsonObject } from '../records.ts';

export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type ConversationChannel = 'h5' | 'alipay_mini' | 'admin_assist';
export type ConversationStatus = 'active' | 'completed' | 'human_fallback' | 'expired';
export type MessageRole = 'user' | 'assistant' | 'tool' | 'system';
export type IntentOutcome = 'clarify' | 'choices' | 'fulfilled' | 'fallback' | 'no_result';

export type ScalarSlot = string | number | boolean | null;

export interface ConversationRecord {
  id: string;
  visitorId: string;
  channel: ConversationChannel;
  locale: AppLocale;
  currentIntent: string | null;
  state: string;
  slotValues: Record<string, ScalarSlot>;
  clarificationCount: number;
  status: ConversationStatus;
  startedAt: Date;
  endedAt: Date | null;
  /** 归档时间（P2-7 子项）：非空表示该对话已归档（被业务线索/代搜请求引用，不删除）。 */
  archivedAt: Date | null;
  updatedAt: Date;
}

function toSlotValues(value: unknown): Record<string, ScalarSlot> {
  return toJsonObject(value) as Record<string, ScalarSlot>;
}

function mapConversation(row: {
  id: string;
  visitor_id: string;
  channel: ConversationChannel;
  locale: AppLocale;
  current_intent: string | null;
  state: string;
  slot_values: unknown;
  clarification_count: number;
  status: ConversationStatus;
  started_at: Date;
  ended_at: Date | null;
  archived_at: Date | null;
  updated_at: Date;
}): ConversationRecord {
  return {
    id: row.id,
    visitorId: row.visitor_id,
    channel: row.channel,
    locale: row.locale,
    currentIntent: row.current_intent,
    state: row.state,
    slotValues: toSlotValues(row.slot_values),
    clarificationCount: row.clarification_count,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    archivedAt: row.archived_at,
    updatedAt: row.updated_at,
  };
}

export class KyselyConversationRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: {
    visitorId: string;
    channel: ConversationChannel;
    locale: AppLocale;
  }): Promise<ConversationRecord> {
    const row = await this.db
      .insertInto('conversations')
      .values({
        visitor_id: input.visitorId,
        channel: input.channel,
        locale: input.locale,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapConversation(row);
  }

  async findById(id: string): Promise<ConversationRecord | null> {
    const row = await this.db
      .selectFrom('conversations')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? mapConversation(row) : null;
  }

  async update(
    id: string,
    patch: {
      currentIntent?: string | null;
      state?: string;
      slotValues?: Record<string, ScalarSlot>;
      clarificationCount?: number;
      status?: ConversationStatus;
      endedAt?: Date | null;
    },
  ): Promise<ConversationRecord> {
    const values: Record<string, unknown> = { updated_at: new Date() };
    if (patch.currentIntent !== undefined) values.current_intent = patch.currentIntent;
    if (patch.state !== undefined) values.state = patch.state;
    if (patch.slotValues !== undefined) values.slot_values = patch.slotValues;
    if (patch.clarificationCount !== undefined) values.clarification_count = patch.clarificationCount;
    if (patch.status !== undefined) values.status = patch.status;
    if (patch.endedAt !== undefined) values.ended_at = patch.endedAt;
    const row = await this.db
      .updateTable('conversations')
      .set(values)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new Error('conversation not found: ' + id);
    return mapConversation(row);
  }
}

export interface ConversationMessageRecord {
  id: string;
  conversationId: string;
  role: MessageRole;
  locale: AppLocale;
  contentText: string;
  structuredContent: Record<string, unknown>;
  modelName: string | null;
  confidence: number | null;
  createdAt: Date;
}

function mapMessage(row: {
  id: string;
  conversation_id: string;
  role: MessageRole;
  locale: AppLocale;
  content_text: string;
  structured_content: unknown;
  model_name: string | null;
  confidence: string | null;
  created_at: Date;
}): ConversationMessageRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    locale: row.locale,
    contentText: row.content_text,
    structuredContent: toJsonObject(row.structured_content),
    modelName: row.model_name,
    confidence: row.confidence === null ? null : Number(row.confidence),
    createdAt: row.created_at,
  };
}

export class KyselyConversationMessageRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: {
    conversationId: string;
    role: MessageRole;
    locale: AppLocale;
    contentText: string;
    structuredContent?: Record<string, unknown>;
    modelName?: string | null;
    promptTokens?: number | null;
    completionTokens?: number | null;
    latencyMs?: number | null;
    confidence?: number | null;
  }): Promise<ConversationMessageRecord> {
    const row = await this.db
      .insertInto('conversation_messages')
      .values({
        conversation_id: input.conversationId,
        role: input.role,
        locale: input.locale,
        content_text: input.contentText,
        structured_content: input.structuredContent ?? {},
        model_name: input.modelName ?? null,
        prompt_tokens: input.promptTokens ?? null,
        completion_tokens: input.completionTokens ?? null,
        latency_ms: input.latencyMs ?? null,
        confidence: input.confidence ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapMessage(row);
  }

  /** 倒序取最近 N 条后翻转为时间正序（会话记忆按时间阅读）。 */
  async listByConversation(input: {
    conversationId: string;
    limit: number;
    before?: Date;
  }): Promise<ConversationMessageRecord[]> {
    const limit = Math.min(Math.max(input.limit, 1), 100);
    let query = this.db
      .selectFrom('conversation_messages')
      .selectAll()
      .where('conversation_id', '=', input.conversationId);
    if (input.before) query = query.where('created_at', '<', input.before);
    const rows = await query.orderBy('created_at', 'desc').limit(limit).execute();
    return rows.map(mapMessage).reverse();
  }

  /**
   * 按 clientMessageId 查用户消息（P2-4）：唯一索引兜底之外的应用层去重，
   * 命中即代表该轮已受理，调用方应直接返回冲突而不是再次执行。
   */
  async findByClientMessageId(input: {
    conversationId: string;
    clientMessageId: string;
  }): Promise<ConversationMessageRecord | null> {
    const row = await this.db
      .selectFrom('conversation_messages')
      .selectAll()
      .where('conversation_id', '=', input.conversationId)
      .where('role', '=', 'user')
      .where(sql<string>`structured_content->>'clientMessageId'`, '=', input.clientMessageId)
      .executeTakeFirst();
    return row ? mapMessage(row) : null;
  }
}

export interface IntentEventRecord {
  id: string;
  conversationId: string;
  messageId: string | null;
  intent: string;
  confidence: number;
  slots: Record<string, unknown>;
  outcome: IntentOutcome;
  createdAt: Date;
}

export class KyselyIntentEventRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: {
    conversationId: string;
    messageId: string | null;
    intent: string;
    confidence: number;
    slots: Record<string, unknown>;
    outcome: IntentOutcome;
  }): Promise<IntentEventRecord> {
    const row = await this.db
      .insertInto('intent_events')
      .values({
        conversation_id: input.conversationId,
        message_id: input.messageId,
        intent: input.intent,
        confidence: input.confidence,
        slots: input.slots,
        outcome: input.outcome,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return {
      id: row.id,
      conversationId: row.conversation_id,
      messageId: row.message_id,
      intent: row.intent,
      confidence: Number(row.confidence),
      slots: toJsonObject(row.slots),
      outcome: row.outcome,
      createdAt: row.created_at,
    };
  }
}
