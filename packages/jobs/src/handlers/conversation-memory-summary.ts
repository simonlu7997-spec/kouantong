/**
 * @ktt/jobs / handlers / conversation-memory-summary —— 异步增量摘要（任务 30 / Memory Gate 3 /
 * ARCH_SPEC §6 第 689–712 行 / §4 第 1044–1053 行）。
 *
 * 按会话增量汇总：只处理 source_last_message_id 之后的新增消息，落库记录
 * source_last_message_id / source_message_count / model_name / prompt_tokens / completion_tokens。
 * 幂等：唯一索引 idx_conversation_memory_summary_conversation 保证单会话单行，无新增消息即跳过
 * （绝不插入第二条，也绝不重复消耗模型调用）。
 * 同意门控（§4 第 1044 行）：无有效画像同意时既不生成也不写库。
 * 本包零依赖：端口以结构化本地接口声明，由 @ktt/db / @ktt/adapters 结构化满足（同 retention-cleanup）。
 */
import type { ClockPort } from '../ports/index.ts';

export const CONVERSATION_MEMORY_SUMMARY_JOB_TYPE = 'memory.summary.incremental';

export type MemorySummaryLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';

export interface MemorySummaryMessagePort {
  id: string;
  role: string;
  text: string;
}

/** 会话增量源快照（同意门控事实 + 自 since 之后的新增消息）。 */
export interface MemorySummarySourceSnapshotPort {
  visitorId: string;
  locale: MemorySummaryLocale;
  consentActive: boolean;
  lastMessageId: string | null;
  messageCount: number;
  messages: MemorySummaryMessagePort[];
}

export interface MemorySummaryStorePort {
  /** 既有摘要增量状态（不存在返回 null）。 */
  getSourceState(
    conversationId: string,
  ): Promise<{ sourceLastMessageId: string | null; sourceMessageCount: number } | null>;
  /** 加载会话增量源（会话不存在返回 null）。 */
  loadSource(input: {
    conversationId: string;
    sinceMessageId: string | null;
  }): Promise<MemorySummarySourceSnapshotPort | null>;
  /** 幂等 upsert：同会话已存在则更新为 active 并刷新 180 天窗口，不新增第二行。 */
  upsertSummary(input: {
    conversationId: string;
    visitorId: string;
    locale: MemorySummaryLocale;
    text: string;
    structured: Record<string, unknown>;
    intentTags: string[];
    sourceLastMessageId: string | null;
    sourceMessageCount: number;
    modelName: string | null;
    promptTokens: number | null;
    completionTokens: number | null;
    at: Date;
  }): Promise<{ created: boolean }>;
}

export interface MemorySummaryGeneratorPort {
  readonly model: string;
  summarize(input: {
    conversationId: string;
    visitorId: string;
    locale: MemorySummaryLocale;
    previousText: string | null;
    messages: MemorySummaryMessagePort[];
  }): Promise<{
    text: string;
    structured: Record<string, unknown>;
    intentTags: string[];
    modelName: string | null;
    promptTokens: number | null;
    completionTokens: number | null;
  }>;
}

export type MemorySummaryRunStatus =
  | 'generated'
  | 'skipped_no_conversation'
  | 'skipped_no_consent'
  | 'skipped_no_increment';

export interface MemorySummaryRunResult {
  conversationId: string;
  status: MemorySummaryRunStatus;
  /** true 表示本次新建行；false 表示更新既有行（幂等可观测）。 */
  created: boolean;
  sourceMessageCount: number;
  intentTags: string[];
}

/**
 * 同意复核端口（P2-14）：生成期间用户可能撤回同意，
 * 写库前必须再确认一次，否则旧任务会把已撤回的摘要写回去。
 */
export interface MemorySummaryConsentPort {
  isActive(visitorId: string): Promise<boolean>;
}

export interface ConversationMemorySummaryDeps {
  store: MemorySummaryStorePort;
  generator: MemorySummaryGeneratorPort;
  consent?: MemorySummaryConsentPort;
  clock?: ClockPort;
  /** 每轮结果回调（写日志/指标，审计生成量）。 */
  onResult?: (result: MemorySummaryRunResult, at: Date) => void;
}

export interface ConversationMemorySummaryHandler {
  (payload: unknown): Promise<void>;
  /** 测试与离线校验用：直接按会话运行并返回统计。 */
  run(conversationId: string): Promise<MemorySummaryRunResult>;
}

function readConversationId(payload: unknown): string | null {
  if (payload === null || typeof payload !== 'object') return null;
  const value = (payload as { conversationId?: unknown }).conversationId;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeIntentTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  for (const tag of tags) {
    if (typeof tag !== 'string') continue;
    const trimmed = tag.trim();
    if (trimmed.length > 0) seen.add(trimmed);
  }
  return [...seen];
}

export function createConversationMemorySummaryHandler(
  deps: ConversationMemorySummaryDeps,
): ConversationMemorySummaryHandler {
  const run = async (conversationId: string): Promise<MemorySummaryRunResult> => {
    const at = deps.clock?.now() ?? new Date();
    const existing = await deps.store.getSourceState(conversationId);
    const source = await deps.store.loadSource({
      conversationId,
      sinceMessageId: existing?.sourceLastMessageId ?? null,
    });

    const finish = (result: MemorySummaryRunResult): MemorySummaryRunResult => {
      deps.onResult?.(result, at);
      return result;
    };

    if (!source) {
      return finish({
        conversationId,
        status: 'skipped_no_conversation',
        created: false,
        sourceMessageCount: existing?.sourceMessageCount ?? 0,
        intentTags: [],
      });
    }
    if (source.consentActive !== true) {
      return finish({
        conversationId,
        status: 'skipped_no_consent',
        created: false,
        sourceMessageCount: existing?.sourceMessageCount ?? 0,
        intentTags: [],
      });
    }
    if (source.messageCount <= 0 || !source.lastMessageId) {
      return finish({
        conversationId,
        status: 'skipped_no_increment',
        created: false,
        sourceMessageCount: existing?.sourceMessageCount ?? 0,
        intentTags: [],
      });
    }

    const sourceMessageCount = (existing?.sourceMessageCount ?? 0) + source.messageCount;
    const draft = await deps.generator.summarize({
      conversationId,
      visitorId: source.visitorId,
      locale: source.locale,
      previousText: null,
      messages: source.messages,
    });
    // P2-14：模型调用期间可能发生撤回，写库前复核；已撤回则丢弃本次结果。
    if (deps.consent && !(await deps.consent.isActive(source.visitorId))) {
      return finish({
        conversationId,
        status: 'skipped_no_consent',
        created: false,
        sourceMessageCount: existing?.sourceMessageCount ?? 0,
        intentTags: [],
      });
    }
    const intentTags = normalizeIntentTags(draft.intentTags);
    const { created } = await deps.store.upsertSummary({
      conversationId,
      visitorId: source.visitorId,
      locale: source.locale,
      text: draft.text,
      structured: draft.structured ?? {},
      intentTags,
      sourceLastMessageId: source.lastMessageId,
      sourceMessageCount,
      modelName: draft.modelName ?? deps.generator.model,
      promptTokens: draft.promptTokens ?? null,
      completionTokens: draft.completionTokens ?? null,
      at,
    });
    return finish({
      conversationId,
      status: 'generated',
      created,
      sourceMessageCount,
      intentTags,
    });
  };

  const handler = async (payload: unknown): Promise<void> => {
    const conversationId = readConversationId(payload);
    if (!conversationId) {
      throw new Error('conversation_memory_summary_missing_conversation_id');
    }
    await run(conversationId);
  };
  return Object.assign(handler, { run });
}

export interface MemorySummaryEnqueuePort {
  enqueue(input: { jobType: string; payload: unknown; dedupeKey?: string; runAt?: Date }): Promise<string>;
}

/** 入队单会话增量摘要；dedupeKey 按会话隔离，避免同一会话并发重复入队。 */
export function scheduleConversationMemorySummary(
  queue: MemorySummaryEnqueuePort,
  conversationId: string,
  at?: Date,
): Promise<string> {
  return queue.enqueue({
    jobType: CONVERSATION_MEMORY_SUMMARY_JOB_TYPE,
    payload: { conversationId },
    dedupeKey: 'memory-summary:' + conversationId,
    ...(at ? { runAt: at } : {}),
  });
}
