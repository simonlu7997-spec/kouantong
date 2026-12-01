/**
 * @ktt/domain-conversation / application / memory-service —— 会话记忆（§6 conversation_messages / conversations）。
 *
 * 记忆 = 会话槽位 + 最近若干轮对话；用于给分类器提供上下文，避免每轮从零理解。
 * 只读取已脱敏的 content_text（入库前已完成 DLP）。
 */
import { filterUnexpiredFacts } from '../domain/memory-ttl.ts';
import { KttError } from '@ktt/contracts';
import type {
  AppLocale,
  ClockPort,
  ConversationContextSnapshot,
  ConversationMessageRecord,
  ConversationMessageRepositoryPort,
  ConversationRecord,
  MemoryAuditPort,
  MemoryFactKey,
  MemoryFactSourceType,
  MemoryItem,
  MemorySummaryCleanupPort,
  ProfileMemoryFactRecord,
  ProfileMemoryFactRepositoryPort,
  ProfileMemoryFactStatus,
} from '../ports/index.ts';

export interface ConversationMemoryDeps {
  messages: ConversationMessageRepositoryPort;
}

export class ConversationMemoryService {
  readonly deps: ConversationMemoryDeps;

  constructor(deps: ConversationMemoryDeps) {
    this.deps = deps;
  }

  async recentMessages(conversationId: string, limit = 8): Promise<ConversationMessageRecord[]> {
    return this.deps.messages.listByConversation({ conversationId, limit });
  }

  async snapshot(conversation: ConversationRecord, limit = 8): Promise<ConversationContextSnapshot> {
    const messages = await this.recentMessages(conversation.id, limit);
    return {
      recentTurns: messages
        .filter((message) => message.role === 'user' || message.role === 'assistant')
        .map((message) => ({
          role: message.role === 'user' ? 'user' : 'assistant',
          text: message.contentText,
        })),
      slotValues: { ...conversation.slotValues },
    };
  }
}

// ── 画像事实与记忆端点（ARCH_SPEC §6 profile_memory_facts / §7.3 / 任务 29 Memory Gate 2）──

/** 画像事实键白名单（与 §6 DDL 的 CHECK 一致，冻结）。 */
export const MEMORY_FACT_KEYS: readonly MemoryFactKey[] = [
  'route',
  'vehicle_type',
  'price_band',
  'hotel_preference',
  'shopping_preference',
  'dining_preference',
  'communication_preference',
];

/** 可纠正白名单：仅画像事实可由访客纠正；摘要（type='summary'）由系统重建，绝不接受自由文本覆盖。 */
export const MEMORY_CORRECTABLE_FACT_KEYS: ReadonlySet<MemoryFactKey> = new Set(MEMORY_FACT_KEYS);

/** 高置信度自动生效阈值：低于该值的行为推断只落 candidate 待确认。 */
export const MEMORY_FACT_AUTO_APPLY_CONFIDENCE = 0.7;
/** 人工纠正确认后的置信度（确定性，非模型生成）。 */
export const MEMORY_FACT_CONFIRMED_CONFIDENCE = 1;

const PRICE_BANDS: readonly string[] = ['budget', 'mid', 'premium'];
const COMMUNICATION_LOCALES: readonly string[] = ['zh-CN', 'ru-RU', 'kk-KZ'];

/**
 * 白名单值域校验：每个画像事实键只允许确定性、可枚举或非空文本/对象取值。
 * 白名单外的自由文本（如价格带 "便宜点"）一律 KTT_1000。
 */
export function assertMemoryFactValue(factKey: MemoryFactKey, value: unknown): void {
  if (factKey === 'price_band') {
    if (typeof value === 'string' && PRICE_BANDS.includes(value)) return;
    throw new KttError('KTT_1000', '价格带仅允许 budget|mid|premium', { factKey, value });
  }
  if (factKey === 'communication_preference') {
    if (typeof value === 'string' && COMMUNICATION_LOCALES.includes(value)) return;
    throw new KttError('KTT_1000', '沟通偏好仅允许 zh-CN|ru-RU|kk-KZ', { factKey, value });
  }
  if (typeof value === 'string') {
    if (value.trim().length > 0 && value.length <= 500) return;
    throw new KttError('KTT_1000', '画像事实文本必须为 1–500 字符', { factKey });
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return;
  throw new KttError('KTT_1000', '画像事实值必须为受支持的白名单取值', { factKey });
}

function assertKnownFactKey(factKey: string): asserts factKey is MemoryFactKey {
  if (!MEMORY_FACT_KEYS.includes(factKey as MemoryFactKey)) {
    throw new KttError('KTT_1000', '未知画像事实键', { factKey });
  }
}

function assertConfidence(confidence: number): void {
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new KttError('KTT_1000', '置信度必须位于 0–1', { confidence });
  }
}

/** 访客可见记忆条目：只暴露白名单字段，剥离任何内部提示文本/模型段落。 */
export function toMemoryItem(record: ProfileMemoryFactRecord): MemoryItem {
  return {
    id: record.id,
    type: 'fact',
    factKey: record.factKey,
    status: record.status,
    value: record.factValue,
    locale: record.valueLocale,
    confidence: record.confidence,
    source: {
      type: record.sourceType,
      messageId: record.sourceMessageId,
      entityType: record.sourceEntityType,
      entityId: record.sourceEntityId,
    },
    observedAt: record.observedAt.toISOString(),
    confirmedAt: record.confirmedAt ? record.confirmedAt.toISOString() : null,
    updatedAt: record.updatedAt.toISOString(),
  };
}

function encodeMemoryCursor(record: ProfileMemoryFactRecord): string {
  return Buffer.from(record.createdAt.toISOString() + '|' + record.id, 'utf8').toString('base64url');
}

function decodeMemoryCursor(cursor: string | undefined | null): { createdAt: Date; id: string } | null {
  if (!cursor) return null;
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  const index = decoded.lastIndexOf('|');
  if (index <= 0) throw new KttError('KTT_1000', '游标非法', { cursor });
  const createdAt = new Date(decoded.slice(0, index));
  const id = decoded.slice(index + 1);
  if (Number.isNaN(createdAt.getTime()) || id.length === 0) {
    throw new KttError('KTT_1000', '游标非法', { cursor });
  }
  return { createdAt, id };
}

export interface RecordMemoryFactInput {
  visitorId: string;
  factKey: MemoryFactKey;
  value: unknown;
  valueLocale?: AppLocale | null;
  sourceType: MemoryFactSourceType;
  sourceMessageId?: string | null;
  sourceEntityType?: string | null;
  sourceEntityId?: string | null;
  confidence: number;
  observedAt?: Date;
  /** 访客显式确认（如纠正/确认候选）时置为 true，直接生效。 */
  confirmed?: boolean;
}

export interface ListMemoriesInput {
  visitorId: string;
  type?: 'fact' | 'summary';
  status?: ProfileMemoryFactStatus;
  cursor?: string | null;
  pageSize?: number;
}

export interface CorrectMemoryInput {
  visitorId: string;
  id: string;
  value: unknown;
  locale?: AppLocale;
  expectedUpdatedAt: string;
  /** 审计上下文：请求 ID 与不可逆 IP 哈希（未装配时写 null）。 */
  requestId?: string | null;
  ipHash?: string | null;
}

/**
 * 同意门控端口（P2-13）：读写入都必须自行校验同意，不能只依赖调用方或撤回清理任务。
 * 缺省（未装配）时保持旧行为，仅用于单元测试；生产装配必须提供。
 */
export interface MemoryConsentPort {
  isActive(visitorId: string): Promise<boolean>;
}

export interface ProfileMemoryServiceDeps {
  facts: ProfileMemoryFactRepositoryPort;
  consent?: MemoryConsentPort;
  /** 撤回同意时清理长期摘要（阶段 3 前缺表安全）。 */
  summaries?: MemorySummaryCleanupPort;
  audit?: MemoryAuditPort;
  clock?: ClockPort;
}

const systemMemoryClock: ClockPort = { now: () => new Date() };

/**
 * 画像事实领域服务（来源追溯 / 冲突判定 / 纠正 / 删除 / 撤回去标识化）。
 *
 * 冲突判定（§7.3 / §4）：
 *  - 高置信度来源（preferences_api / explicit_message / completed_order / operator_correction）
 *    或已确认 → 生效：同 fact_key 既有候选/生效事实全部置 superseded（留痕），新事实 status='active'；
 *  - 低置信度行为推断（confidence < 阈值）→ status='candidate'，等待访客确认（PATCH 纠正即确认）。
 *
 * 撤销（§4 第 1044 行）：同意门控先行保证检索零命中（ConversationMemoryGate 每次读取都校验同意），
 * 随后清空事实值、删除摘要并写审计。
 */
export class ProfileMemoryService {
  readonly deps: ProfileMemoryServiceDeps;

  constructor(deps: ProfileMemoryServiceDeps) {
    this.deps = deps;
  }

  private now(): Date {
    return (this.deps.clock ?? systemMemoryClock).now();
  }

  /** 写入画像事实（来源可追溯；冲突覆盖留痕）。 */
  async recordFact(input: RecordMemoryFactInput): Promise<MemoryItem> {
    // P2-13：写入前强制校验同意（撤回后即使清理任务失败也不得再写）。
    if (this.deps.consent && !(await this.deps.consent.isActive(input.visitorId))) {
      throw new KttError('KTT_1002', '未获得记忆授权，不能写入画像事实', { visitorId: input.visitorId });
    }
    assertKnownFactKey(input.factKey);
    assertMemoryFactValue(input.factKey, input.value);
    assertConfidence(input.confidence);
    if (input.sourceType === 'explicit_message' && !input.sourceMessageId) {
      throw new KttError('KTT_1000', 'explicit_message 来源必须携带 source_message_id', {
        factKey: input.factKey,
      });
    }
    const at = this.now();
    const observedAt = input.observedAt ?? at;
    const autoApply =
      input.sourceType === 'operator_correction' ||
      input.confirmed === true ||
      (input.sourceType !== 'behavior_inference' && input.confidence >= MEMORY_FACT_AUTO_APPLY_CONFIDENCE);
    const status: 'candidate' | 'active' = autoApply ? 'active' : 'candidate';
    if (status === 'active') {
      await this.deps.facts.supersedeLiveByKey({ visitorId: input.visitorId, factKey: input.factKey, at });
    }
    const record = await this.deps.facts.insert({
      visitorId: input.visitorId,
      factKey: input.factKey,
      factValue: input.value,
      valueLocale: input.valueLocale ?? null,
      sourceType: input.sourceType,
      sourceMessageId: input.sourceMessageId ?? null,
      sourceEntityType: input.sourceEntityType ?? null,
      sourceEntityId: input.sourceEntityId ?? null,
      confidence: input.confidence,
      status,
      observedAt,
      confirmedAt: status === 'active' ? at : null,
      at,
    });
    return toMemoryItem(record);
  }

  /** GET /me/memories：仅当前访客；type='summary' 在阶段 3 前安全返回空集合。 */
  async list(input: ListMemoriesInput): Promise<{ items: MemoryItem[]; nextCursor: string | null }> {
    // P2-13：读取同样先校验同意——撤回后不依赖清理任务也必须是零命中。
    if (this.deps.consent && !(await this.deps.consent.isActive(input.visitorId))) {
      return { items: [], nextCursor: null };
    }
    const pageSize = Math.min(Math.max(input.pageSize ?? 20, 1), 100);
    if (input.type === 'summary') return { items: [], nextCursor: null };
    const statuses: ProfileMemoryFactStatus[] | undefined = input.status ? [input.status] : undefined;
    const rows = await this.deps.facts.listForVisitor({
      visitorId: input.visitorId,
      statuses,
      limit: pageSize + 1,
      cursor: decodeMemoryCursor(input.cursor),
    });
    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    // 短 TTL 策略：过期事实不再返回（行保留可审计），见 domain/memory-ttl.ts。
    const live = filterUnexpiredFacts(page, this.now());
    const last = page[page.length - 1];
    return {
      items: live.map(toMemoryItem),
      nextCursor: hasMore && last ? encodeMemoryCursor(last) : null,
    };
  }

  /** PATCH /me/memories/:id：仅纠正白名单画像事实；摘要由系统重建（此处一律 1003 不可寻址）。 */
  async correct(input: CorrectMemoryInput): Promise<MemoryItem> {
    const existing = await this.deps.facts.findById(input.id);
    if (!existing || existing.visitorId !== input.visitorId || existing.status === 'deleted') {
      throw new KttError('KTT_1003', '记忆不存在', { memoryId: input.id });
    }
    if (existing.status === 'superseded') {
      throw new KttError('KTT_1005', '该记忆已被更高置信度来源覆盖，无法纠正', { memoryId: input.id });
    }
    if (!MEMORY_CORRECTABLE_FACT_KEYS.has(existing.factKey)) {
      throw new KttError('KTT_1000', '该记忆类型不在可纠正白名单内', { factKey: existing.factKey });
    }
    if (existing.updatedAt.toISOString() !== input.expectedUpdatedAt) {
      throw new KttError('KTT_1005', '资源版本冲突，请刷新后重试', {
        expectedUpdatedAt: input.expectedUpdatedAt,
        actualUpdatedAt: existing.updatedAt.toISOString(),
      });
    }
    assertMemoryFactValue(existing.factKey, input.value);
    const at = this.now();
    // 纠正即人工确认：同 fact_key 的既有候选/生效/争议事实让位（留痕），被纠正行随后置为 active。
    await this.deps.facts.supersedeLiveByKey({ visitorId: existing.visitorId, factKey: existing.factKey, at });
    const updated = await this.deps.facts.correct({
      id: existing.id,
      factValue: input.value,
      valueLocale: input.locale ?? existing.valueLocale,
      confidence: MEMORY_FACT_CONFIRMED_CONFIDENCE,
      confirmed: true,
      at,
    });
    if (!updated) throw new KttError('KTT_1003', '记忆不存在', { memoryId: input.id });
    // 治理要求：用户行使「纠正」权必须留痕（不可变审计）。
    if (this.deps.audit) {
      await this.deps.audit.append({
        actorType: 'visitor',
        actorId: existing.visitorId,
        action: 'profile.memory.corrected',
        resourceType: 'profile_memory_fact',
        resourceId: existing.id,
        requestId: input.requestId ?? null,
        ipHash: input.ipHash ?? null,
        beforeData: { factKey: existing.factKey, status: existing.status },
        afterData: { factKey: updated.factKey, status: updated.status, valueSet: true, at: at.toISOString() },
      });
    }
    return toMemoryItem(updated);
  }

  /** DELETE /me/memories/:id：可删画像事实或长期摘要；重复删除仍返回 deleted。 */
  async remove(input: {
    visitorId: string;
    id: string;
    requestId?: string | null;
    ipHash?: string | null;
  }): Promise<{ id: string; status: 'deleted' }> {
    const existing = await this.deps.facts.findById(input.id);
    if (!existing || existing.visitorId !== input.visitorId) {
      throw new KttError('KTT_1003', '记忆不存在', { memoryId: input.id });
    }
    const at = this.now();
    if (existing.status !== 'deleted') {
      await this.deps.facts.softDelete({ id: input.id, at });
      // 治理要求：用户行使「删除」权必须留痕；重复删除不重复写审计。
      if (this.deps.audit) {
        await this.deps.audit.append({
          actorType: 'visitor',
          actorId: existing.visitorId,
          action: 'profile.memory.deleted',
          resourceType: 'profile_memory_fact',
          resourceId: existing.id,
          requestId: input.requestId ?? null,
          ipHash: input.ipHash ?? null,
          beforeData: { factKey: existing.factKey, status: existing.status },
          afterData: { status: 'deleted', at: at.toISOString() },
        });
      }
    }
    return { id: input.id, status: 'deleted' };
  }

  /**
   * 撤回同意清理（§4 第 1044 行）：检索零命中由同意门控先行保证；
   * 本方法清空事实值、删除摘要并写审计。幂等（已清空的访客重复调用不影响）。
   */
  async revokeCleanup(input: {
    visitorId: string;
    requestId?: string | null;
    ipHash?: string | null;
  }): Promise<{ factsCleared: number; summariesDeleted: number }> {
    const at = this.now();
    const factsCleared = await this.deps.facts.purgeByVisitor({ visitorId: input.visitorId, at });
    const summariesDeleted = this.deps.summaries
      ? await this.deps.summaries.deleteAllForVisitor({ visitorId: input.visitorId, at })
      : 0;
    if (this.deps.audit) {
      await this.deps.audit.append({
        actorType: 'visitor',
        actorId: input.visitorId,
        action: 'profile.memory.revoked',
        resourceType: 'profile_memory_fact',
        resourceId: input.visitorId,
        requestId: input.requestId ?? null,
        ipHash: input.ipHash ?? null,
        beforeData: { factsCleared },
        afterData: { factsCleared, summariesDeleted, at: at.toISOString() },
      });
    }
    return { factsCleared, summariesDeleted };
  }
}
