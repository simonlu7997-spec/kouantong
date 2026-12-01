/**
 * @ktt/domain-conversation / ports —— 对话编排领域 Port（ARCH_SPEC §4.1 #11 / §4.3 规则 4/5）
 *
 * 领域包不导入 Kysely / pg / SQL，也不导入任何外部 SDK：
 * LLM 分类、候选检索与持久化都由 @ktt/adapters 与 @ktt/db 以结构化类型满足。
 */
import type { Intent, IntentResult } from '../domain/intents.ts';
import type { GroundedComparison, GroundedFact } from '../domain/grounded-facts.ts';
import type { GroundedComposeResult } from '../domain/grounded-compose.ts';

export type { Intent, IntentResult, SafetyLevel } from '../domain/intents.ts';
/**
 * 联合结构化输出的可注入缝：话术候选类型在此暴露，适配器（@ktt/adapters）与测试桩
 * 通过同一个 IntentClassifierPort 返回「意图/槽位 + 可选话术候选」，不新增第二次 LLM 调用。
 */
export type { PhraseCandidates, PhraseKind } from '../domain/phrases.ts';

/**
 * 有据表达（Grounded Composer）Port —— 小二哥智能层 v1 §6.1。
 *
 * 模型只能引用 facts/comparisons 里的证据；返回 null 或校验失败时由编排层回退模板。
 */
export interface GroundedComposeInput {
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  userRequest?: string;
  candidates: readonly ChoiceCandidate[];
  facts: readonly GroundedFact[];
  comparisons: readonly GroundedComparison[];
}

export interface GroundedComposeMeta {
  modelName: string;
  promptVersion: string;
  latencyMs: number;
  ok: boolean;
  failureClass?: string;
}

export interface GroundedComposerPort {
  readonly model: string;
  compose(input: GroundedComposeInput): Promise<{ result: GroundedComposeResult | null; meta: GroundedComposeMeta }>;
}

export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type ConversationChannel = 'h5' | 'alipay_mini' | 'admin_assist';
export type ConversationStatus = 'active' | 'completed' | 'human_fallback' | 'expired';
export type MessageRole = 'user' | 'assistant' | 'tool' | 'system';
export type IntentOutcome = 'clarify' | 'choices' | 'fulfilled' | 'fallback' | 'no_result';
export type ChoiceReason =
  | 'normal'
  | 'insufficient_supply'
  | 'no_result'
  | 'refinement'
  | 'refinement_exhausted'
  | 'refinement_invalid';
export type FallbackMode = 'none' | 'rules' | 'shortcuts' | 'human' | 'no_result';

/** 对话状态机状态（§4.4，小写落库到 conversations.state）。 */
export type ConversationState =
  | 'listening'
  | 'classifying'
  | 'clarifying'
  | 'selecting'
  | 'awaiting_choice'
  | 'fulfilling'
  | 'completed'
  | 'recoverable_error'
  | 'human_fallback';

export interface ClockPort {
  now(): Date;
}

export interface IdGeneratorPort {
  next(): string;
}

export const systemClock: ClockPort = { now: () => new Date() };

// ── 意图分类（LLMPort 的精简端口；§7.8 的 LLMPort.classifyIntent 由适配器包装）──

export interface ConversationContextSnapshot {
  recentTurns: Array<{ role: 'user' | 'assistant'; text: string }>;
  slotValues: Record<string, string | number | boolean | null>;
  /**
   * 最近一次成功 choices 响应的候选快照（Task 33）：只含 id 与价格/距离派生数值，
   * 供 refine_choices 在同一轮分类调用中判定方向与 excludeChoiceIds；不得注入用户可见事实。
   */
  choiceSnapshot?: {
    businessIntent: string;
    candidateIds: string[];
    shownIds: string[];
    excludedIds: string[];
    entries: Array<{
      id: string;
      orderIndex: number;
      priceFen: number | null;
      distanceMeters: number | null;
    }>;
  } | null;
  /**
   * 白名单记忆提示（任务 28 / ARCH_SPEC §4.1 模块 11）：仅在画像同意有效时存在，
   * 优先级低于「当前用户表达」与 L0；分类器可读，注入事实仍由工具/数据库提供。
   */
  memory?: MemoryPromptSection;
}

export interface ClassifierInput {
  locale: AppLocale;
  /** 已完成脱敏与规范化的用户文本。 */
  text: string;
  allowedIntents: readonly Intent[];
  context: ConversationContextSnapshot;
}

/**
 * 返回 unknown：模型输出必须经 @ktt/domain-conversation 的严格 Schema 校验后才可使用；
 * 非法输出由编排层走降级链路，绝不放行。
 */
export interface IntentClassifierPort {
  classify(input: ClassifierInput): Promise<unknown>;
}

/** ARCH_SPEC §7.8 LLMPort 的意图部分（适配器实现；翻译见 @ktt/adapters/deepseek）。 */
export interface LLMPort {
  classifyIntent(input: {
    locale: AppLocale;
    text: string;
    allowedIntents: Intent[];
  }): Promise<IntentResult>;
}

// ── 会话记忆（§6 conversations / conversation_messages / intent_events）───────

export interface ConversationRecord {
  id: string;
  visitorId: string;
  channel: ConversationChannel;
  locale: AppLocale;
  currentIntent: string | null;
  state: ConversationState;
  slotValues: Record<string, string | number | boolean | null>;
  clarificationCount: number;
  status: ConversationStatus;
  startedAt: Date;
  endedAt: Date | null;
  updatedAt: Date;
}

export interface ConversationCreateInput {
  visitorId: string;
  channel: ConversationChannel;
  locale: AppLocale;
}

export interface ConversationUpdateInput {
  currentIntent?: string | null;
  state?: ConversationState;
  slotValues?: Record<string, string | number | boolean | null>;
  clarificationCount?: number;
  status?: ConversationStatus;
  endedAt?: Date | null;
}

export interface ConversationRepositoryPort {
  create(input: ConversationCreateInput): Promise<ConversationRecord>;
  findById(id: string): Promise<ConversationRecord | null>;
  update(id: string, patch: ConversationUpdateInput): Promise<ConversationRecord>;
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

export interface ConversationMessageCreateInput {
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
}

export interface ConversationMessageRepositoryPort {
  create(input: ConversationMessageCreateInput): Promise<ConversationMessageRecord>;
  listByConversation(input: {
    conversationId: string;
    limit: number;
    before?: Date;
  }): Promise<ConversationMessageRecord[]>;
  /** P2-4：按 clientMessageId 查用户消息，用于拒绝重复受理。 */
  findByClientMessageId(input: {
    conversationId: string;
    clientMessageId: string;
  }): Promise<ConversationMessageRecord | null>;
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

export interface IntentEventCreateInput {
  conversationId: string;
  messageId: string | null;
  intent: string;
  confidence: number;
  slots: Record<string, unknown>;
  outcome: IntentOutcome;
}

export interface IntentEventRepositoryPort {
  create(input: IntentEventCreateInput): Promise<IntentEventRecord>;
}

// ── 候选与画像（候选只能来自只读工具返回；数字/状态不由 LLM 生成）──────────

export interface ChoiceCandidate {
  /** 稳定标识（商家/商品/报价 ID）。 */
  id: string;
  kind: string;
  title: string;
  subtitle: string;
  /** 确定性排序分（由工具/领域计算，非 LLM 生成）。 */
  score: number;
  payload: Record<string, unknown>;
}

export interface ConversationProfile {
  priceBand?: 'budget' | 'mid' | 'premium' | null;
  routeText?: string | null;
  vehicleType?: string | null;
  visitFrequency?: string | null;
  preferences?: Record<string, unknown>;
  /** 画像更新时间：用于 L1 注入侧的 TTL 判定（缺省视为不可验证 → 丢弃字段）。 */
  updatedAt?: string | Date | null;
}

export interface ConversationProfilePort {
  load(visitorId: string): Promise<ConversationProfile | null>;
}

// ── 记忆门控与分层注入（ARCH_SPEC §7.8 ConversationMemoryPort / §4.1 模块 11 / 任务 28）──
//
// 分层语义（冻结基线）：
//   L0 当前会话消息/意图/槽位（ConversationContextSnapshot；完成当前会话所必需，无需同意）；
//   L1 跨会话画像（user_profiles 白名单字段；仅在同意有效时可读）；
//   L2 长期摘要（按当前意图最多 2 条；阶段 1 摘要表未迁移 → 恒为空集合，安全降级）。
// 本模块只定义结构化 Port：数据库实现位于 @ktt/db，领域包不导入 SQL/Kysely（§4.3 规则 4）。

export type PriceBand = 'budget' | 'mid' | 'premium';

/** L1 白名单画像快照（只读；不含身份标识、手机号、订单记录或原始模型段落）。 */
export interface MemoryProfile {
  /** 首选语言（来自 visitors.preferred_locale；仅用于语言对齐，不推断其他画像）。 */
  preferredLocale?: AppLocale | null;
  /** 画像更新时间：L1 注入侧 TTL 判定依据（缺失视为不可验证 → 丢弃字段）。 */
  updatedAt?: string | Date | null;
  routeText?: string | null;
  vehicleType?: string | null;
  priceBand?: PriceBand | null;
  visitFrequency?: string | null;
  /** 白名单结构化偏好；注入前必须裁剪，禁止原样透传未知键。 */
  preferences?: Record<string, unknown>;
}

/** 注入分类器的白名单记忆提示（不含 ID、联系方式与业务事实）。 */
export interface MemoryPromptSection {
  profile?: {
    /** 首选语言提示（来自 L1 preferred_locale），仅作语言对齐。 */
    preferredLocale?: AppLocale;
    routeText?: string;
    vehicleType?: string;
    priceBand?: PriceBand;
    visitFrequency?: string;
    preferences?: Record<string, unknown>;
  };
  /** L2 背景线索（最多 2 条）；只提供背景，不填充交易关键槽位。 */
  summaries?: Array<{ intent: string | null; text: string }>;
}

/** L2 最小必要摘要（无向量、无业务事实断言）。 */
export interface MemorySummary {
  id: string;
  intent: string | null;
  locale: AppLocale;
  text: string;
  structured: Record<string, unknown>;
  /** ISO 8601；检索须附带 status='active' 且未过期（阶段 3 语义，阶段 1 恒空）。 */
  expiresAt: string;
}

/** 本轮真实请求：当前用户表达优先于任何历史记忆（L0/L1/L2）。 */
export interface CurrentRequest {
  locale: AppLocale;
  intent?: string;
  text?: string;
  slots?: Record<string, string | number | boolean | null>;
}

export interface MemoryContext {
  /** 同意门控结果；false 表示本次不得注入任何 L1/L2（读取超时降级同样返回 false）。 */
  consentActive: boolean;
  profile: MemoryProfile | null;
  summaries: MemorySummary[];
}

/** §7.8：只能重排工具/DB 已返回的真实候选；实现必须断言排序前后候选 id 多重集合一致。 */
export interface ConversationMemoryPort {
  loadContext(input: {
    visitorId: string;
    conversationId: string;
    intent?: string;
    locale: AppLocale;
    summaryLimit: 2;
  }): Promise<MemoryContext>;
  rankCandidates<T extends { id: string }>(input: {
    candidates: T[];
    profile: MemoryProfile | null;
    currentRequest: CurrentRequest;
  }): Promise<T[]>;
}

/** visitors 同意事实（由 @ktt/db 的 VisitorRecord 结构化满足）。 */
export interface VisitorConsentRecord {
  profileConsentAt: Date | null;
  consentRevokedAt: Date | null;
  /** 首选语言（L1 白名单字段之一；仅同意有效时可读）。 */
  preferredLocale?: AppLocale;
}

export interface VisitorConsentPort {
  findById(id: string): Promise<VisitorConsentRecord | null>;
}

export interface MemoryProfileRepositoryPort {
  get(visitorId: string): Promise<MemoryProfile | null>;
}

export interface MemorySummaryRepositoryPort {
  listActive(input: {
    visitorId: string;
    intent?: string;
    locale: AppLocale;
    limit: number;
    now: string;
  }): Promise<MemorySummary[]>;
}

// ── 画像事实与记忆端点（ARCH_SPEC §6 profile_memory_facts / §7.3 / 任务 29 Memory Gate 2）──
//
// 阶段 2 端口语义（冻结基线）：
//  - 只读/写入都受画像同意门控（§4 第 1044 行）：无有效同意时不得返回或写入任何事实；
//  - 来源可追溯：每条事实携带 source_type / source_message_id / source_entity_*；
//  - 冲突：同 fact_key 高置信度覆盖 → 旧行 superseded；低置信度行为推断 → candidate 待确认；
//  - 纠正仅限白名单画像事实；摘要由系统重建，绝不接受自由文本覆盖。

export type MemoryItemType = 'fact' | 'summary';
/** 画像事实键（与 §6 DDL 的 CHECK 一致，冻结）。 */
export type MemoryFactKey =
  | 'route'
  | 'vehicle_type'
  | 'price_band'
  | 'hotel_preference'
  | 'shopping_preference'
  | 'dining_preference'
  | 'communication_preference';
export type MemoryFactSourceType =
  | 'preferences_api'
  | 'explicit_message'
  | 'completed_order'
  | 'behavior_inference'
  | 'operator_correction';
export type ProfileMemoryFactStatus = 'candidate' | 'active' | 'superseded' | 'disputed' | 'deleted';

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
  status: ProfileMemoryFactStatus;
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
  factKey?: MemoryFactKey;
  statuses?: readonly ProfileMemoryFactStatus[];
  limit: number;
  cursor?: { createdAt: Date; id: string } | null;
}

/** profile_memory_facts 仓储 Port（@ktt/db 以结构化类型实现；领域包不导入 SQL/Kysely）。 */
export interface ProfileMemoryFactRepositoryPort {
  insert(input: InsertProfileMemoryFactInput): Promise<ProfileMemoryFactRecord>;
  findById(id: string): Promise<ProfileMemoryFactRecord | null>;
  listLiveByKey(input: { visitorId: string; factKey: MemoryFactKey }): Promise<ProfileMemoryFactRecord[]>;
  supersedeLiveByKey(input: { visitorId: string; factKey: MemoryFactKey; at: Date }): Promise<number>;
  correct(input: {
    id: string;
    factValue: unknown;
    valueLocale?: AppLocale | null;
    confidence: number;
    confirmed: boolean;
    at: Date;
  }): Promise<ProfileMemoryFactRecord | null>;
  softDelete(input: { id: string; at: Date }): Promise<ProfileMemoryFactRecord | null>;
  listForVisitor(input: ListProfileMemoryFactsInput): Promise<ProfileMemoryFactRecord[]>;
  purgeByVisitor(input: { visitorId: string; at: Date }): Promise<number>;
}

/** 长期摘要撤回清理 Port（阶段 3 前为缺表安全的空操作）。 */
export interface MemorySummaryCleanupPort {
  deleteAllForVisitor(input: { visitorId: string; at: Date }): Promise<number>;
}

/** 记忆审计写入（结构上满足 @ktt/db KyselyAuditLogRepository.append）。 */
export interface MemoryAuditWrite {
  actorType: 'visitor' | 'system';
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  ipHash: string | null;
  beforeData: unknown;
  afterData: unknown;
}

export interface MemoryAuditPort {
  append(entry: MemoryAuditWrite): Promise<void>;
}

/** 端点返回的访客可见记忆条目（不含任何内部提示文本/模型段落）。 */
export interface MemoryItem {
  id: string;
  type: MemoryItemType;
  factKey: MemoryFactKey | null;
  status: ProfileMemoryFactStatus;
  value: unknown;
  locale: AppLocale | null;
  confidence: number | null;
  source: {
    type: MemoryFactSourceType | null;
    messageId: string | null;
    entityType: string | null;
    entityId: string | null;
  };
  observedAt: string;
  confirmedAt: string | null;
  updatedAt: string;
}

// ── 领域错误（编排层降级用；不向上抛原始异常）───────────────────────────────

// ── 长期摘要生成与检索（conversation_memory_summaries；任务 30 / Memory Gate 3）─────
//
// 阶段 3 语义（冻结基线 §6 第 689–712 行 / §4 第 1044–1053 行）：
//  - 摘要只允许在有效画像同意下读写；无有效同意时既不生成也不检索（检索零命中）；
//  - 异步增量：按会话增量汇总，记录 source_last_message_id / source_message_count /
//    model_name / prompt_tokens / completion_tokens；
//  - 固定 180 天过期（expires_at = created_at + interval '180 days'）；到期清理置 status='deleted'
//    并清空摘要内容，绝不继续个性化使用。

/** 生成器读取的会话消息最小必要字段（不含联系方式等业务事实）。 */
export interface MemorySummarySourceMessage {
  id: string;
  role: string;
  text: string;
}

/** 会话增量摘要源：仅返回「自 since 之后」的新增消息与同意事实。 */
export interface MemorySummarySourceSnapshot {
  visitorId: string;
  locale: AppLocale;
  /** 有效画像同意（撤回严格优先，§2.4 / §6.1）。 */
  consentActive: boolean;
  /** 本次窗口最后一条消息 id（作为 source_last_message_id 落库）。 */
  lastMessageId: string | null;
  /** 本次窗口新增消息数（0 表示无增量）。 */
  messageCount: number;
  messages: MemorySummarySourceMessage[];
}

export interface MemorySummaryGenerationInput {
  conversationId: string;
  visitorId: string;
  locale: AppLocale;
  /** 既有摘要文本（增量上下文；无则 null）。 */
  previousText: string | null;
  /** 自 source_last_message_id 之后的新增消息（增量窗口）。 */
  messages: MemorySummarySourceMessage[];
}

/** 生成结果（无业务事实断言；intent_tags 供按意图检索）。 */
export interface MemorySummaryDraft {
  text: string;
  structured: Record<string, unknown>;
  intentTags: string[];
  modelName: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
}

/** 摘要生成 Port（DeepSeek stub/real 双实现；缺 Key 时 stub 兜底）。 */
export interface MemorySummaryGeneratorPort {
  readonly model: string;
  summarize(input: MemorySummaryGenerationInput): Promise<MemorySummaryDraft>;
}

/** 摘要增量状态（幂等基线：同会话重复执行不产生第二条）。 */
export interface MemorySummarySourceState {
  sourceLastMessageId: string | null;
  sourceMessageCount: number;
}

export interface MemorySummaryUpsertInput {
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
}

/**
 * 摘要读写 Port（@ktt/db 结构化满足；@ktt/jobs 的同名本地接口与之结构一致）。
 * upsert 依据唯一索引 idx_conversation_memory_summary_conversation 保证单会话单行。
 */
export interface MemorySummaryStorePort {
  /** 既有摘要增量状态（不存在返回 null）。 */
  getSourceState(conversationId: string): Promise<MemorySummarySourceState | null>;
  /** 加载会话增量源（含同意门控事实；会话不存在返回 null）。 */
  loadSource(input: {
    conversationId: string;
    sinceMessageId: string | null;
  }): Promise<MemorySummarySourceSnapshot | null>;
  /** 幂等 upsert：同会话已存在则更新并重置为 active，不新增第二行。 */
  upsertSummary(input: MemorySummaryUpsertInput): Promise<{ created: boolean }>;
}

/** 固定 180 天过期清理 Port（置 status='deleted' 并清空摘要内容；批量上限 + 幂等）。 */
export interface MemorySummaryRetentionPort {
  sweepExpired(input: { now: Date; batchLimit: number }): Promise<{ expiredSummaries: number }>;
}

export class ConversationDomainError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ConversationDomainError';
    this.code = code;
    this.details = details;
  }
}
