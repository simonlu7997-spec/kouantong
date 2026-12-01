/**
 * @ktt/domain-conversation / application / memory-gate —— 记忆读取门控与确定性重排（任务 28 / ARCH_SPEC §7.8）。
 *
 * 阶段 1（Memory Gate 1）只做只读闭环，不新增 DDL、不自动写画像、不生成摘要、不新增模型调用：
 *  - L1：仅在 `profile_consent_at IS NOT NULL AND (consent_revoked_at IS NULL OR profile_consent_at > consent_revoked_at)`
 *    时读取 `user_profiles` 白名单字段；否则一律命中 0（consentActive=false / profile=null / summaries=[]）。
 *  - L2：摘要表在阶段 1 尚未迁移，仓储安全返回空集合，绝不因缺表报错、绝不阻断对话。
 *  - 150ms 读取超时 → 完整降级（等价无记忆：consentActive=false、profile=null、summaries=[]）。
 *  - 排序只重排工具/数据库已返回的真实候选：实现断言排序前后 id 多重集合一致，且不改写任何候选字段。
 */
import { applyProfileTtl } from '../domain/memory-ttl.ts';
import {
  ConversationDomainError,
  type ConversationMemoryPort,
  type CurrentRequest,
  type MemoryContext,
  type MemoryProfile,
  type MemorySummaryRepositoryPort,
  type MemoryProfileRepositoryPort,
  type MemorySummary,
  type PriceBand,
  type VisitorConsentPort,
} from '../ports/index.ts';

/** 记忆读取硬超时（§8：读取 150ms 超时空画像降级）。 */
export const MEMORY_READ_TIMEOUT_MS = 150;

/** L2 每次最多注入的摘要条数（§4.1 模块 11 / §7.8 summaryLimit=2）。 */
export const MEMORY_SUMMARY_LIMIT = 2;

/** 价格带匹配加权重（确定性，非模型生成）；与 domain/present.ts 的基础权重保持一致。 */
export const MEMORY_PRICE_BAND_BONUS = 5;

export const EMPTY_MEMORY_CONTEXT: MemoryContext = {
  consentActive: false,
  profile: null,
  summaries: [],
};

const PRICE_BANDS: readonly PriceBand[] = ['budget', 'mid', 'premium'];

export interface ConversationMemoryGateDeps {
  visitors: VisitorConsentPort;
  profiles: MemoryProfileRepositoryPort;
  /** 阶段 1 摘要表未迁移；缺省即视为无 L2（summaries 恒为 []）。 */
  summaries?: MemorySummaryRepositoryPort;
  /**
   * 阶段 3 独立回滚开关（§6.4）：显式 false 时不读 L2（summaries 恒为 []），
   * 回到阶段 1 行为。缺省（undefined）保持既有读取语义（向后兼容阶段 1 契约）。
   */
  summaryEnabled?: boolean;
  /** 检索命中回调（写指标，§4.1 #13）。 */
  onSummariesLoaded?: (event: { count: number; intent: string | null; at: Date }) => void;
  /** 可注入时钟（测试用固定时钟；缺省使用系统时间）。 */
  now?: () => Date;
  timeoutMs?: number;
}

/** 同意门控（§2.4 / §6.1）：撤回严格优先于任何缓存或历史同意。 */
/**
 * 意图匹配（§7.8）：摘要检索必须按当前意图的 intent_tags 匹配。
 * intent 未提供时不额外过滤（阶段 1 契约）；提供时仅接受同意图摘要。
 */
export function summaryMatchesIntent(
  summary: Pick<MemorySummary, 'intent'>,
  intent: string | null | undefined,
): boolean {
  if (!intent) return true;
  return summary.intent === intent;
}

export function hasActiveProfileConsent(consent: {
  profileConsentAt: Date | null;
  consentRevokedAt: Date | null;
}): boolean {
  if (consent.profileConsentAt === null) return false;
  if (consent.consentRevokedAt === null) return true;
  return consent.profileConsentAt.getTime() > consent.consentRevokedAt.getTime();
}

function normalizePriceBand(value: unknown): PriceBand | null {
  return typeof value === 'string' && (PRICE_BANDS as readonly string[]).includes(value)
    ? (value as PriceBand)
    : null;
}

/** 有效价格带：当前表达 > L1（本轮显式声明覆盖历史画像）。 */
export function effectivePriceBand(
  profile: MemoryProfile | null,
  currentRequest: CurrentRequest | undefined,
): PriceBand | null {
  const fromRequest = normalizePriceBand(currentRequest?.slots?.priceBand);
  if (fromRequest) return fromRequest;
  return normalizePriceBand(profile?.priceBand);
}

function numericScore(candidate: unknown): number {
  if (candidate !== null && typeof candidate === 'object' && 'score' in candidate) {
    const value = (candidate as { score?: unknown }).score;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return 0;
}

/** 候选价格带：兼容 payload.priceBand（ChoiceCandidate）与顶层 priceBand。 */
function candidatePriceBand(candidate: unknown): string | null {
  if (candidate === null || typeof candidate !== 'object') return null;
  const record = candidate as Record<string, unknown>;
  if (typeof record.priceBand === 'string') return record.priceBand;
  const payload = record.payload;
  if (payload !== null && typeof payload === 'object') {
    const nested = (payload as Record<string, unknown>).priceBand;
    if (typeof nested === 'string') return nested;
  }
  return null;
}

/**
 * 确定性软排序：分数降序 + 价格带命中的固定权重，同分按 id 升序
 * （与 domain/present.ts#deterministicRank 的排序语义一致）。
 *
 * priceBand 为 null 时即「基础排序」（记忆关闭）：结果与确定性基线完全相同。
 * 只读候选、只重排数组，绝不新增/删除候选或改写任何字段（含价格）。
 */
export function rankByPriceBand<T extends { id: string }>(
  candidates: readonly T[],
  priceBand: PriceBand | null,
): T[] {
  const scored = candidates.map((candidate) => ({
    candidate,
    score:
      numericScore(candidate) +
      (priceBand && candidatePriceBand(candidate) === priceBand ? MEMORY_PRICE_BAND_BONUS : 0),
  }));
  scored.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return left.candidate.id.localeCompare(right.candidate.id);
  });
  return scored.map((entry) => entry.candidate);
}

/** 断言排序前后候选 id 多重集合一致（§7.8 冻结契约）。 */
export function assertSameCandidateMultiset(
  before: readonly { id: string }[],
  after: readonly { id: string }[],
): void {
  const fingerprint = (items: readonly { id: string }[]): string =>
    items
      .map((item) => item.id)
      .sort((left, right) => left.localeCompare(right))
      .join('\u0000');
  if (fingerprint(before) !== fingerprint(after)) {
    throw new ConversationDomainError('KTT_9000', '记忆排序改变了真实候选集合，已拒绝', {
      beforeCount: before.length,
      afterCount: after.length,
    });
  }
}

export class ConversationMemoryGate implements ConversationMemoryPort {
  readonly deps: ConversationMemoryGateDeps;
  readonly timeoutMs: number;

  constructor(deps: ConversationMemoryGateDeps) {
    this.deps = deps;
    this.timeoutMs = deps.timeoutMs ?? MEMORY_READ_TIMEOUT_MS;
  }

  /** 读失败/超时一律等价无记忆，不向编排层抛错（不得阻断核心旅程）。 */
  async loadContext(input: {
    visitorId: string;
    conversationId: string;
    intent?: string;
    locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
    summaryLimit: 2;
  }): Promise<MemoryContext> {
    try {
      return await this.withTimeout(this.readContext(input));
    } catch {
      return { ...EMPTY_MEMORY_CONTEXT, summaries: [] };
    }
  }

  async rankCandidates<T extends { id: string }>(input: {
    candidates: T[];
    profile: MemoryProfile | null;
    currentRequest: CurrentRequest;
  }): Promise<T[]> {
    const priceBand = effectivePriceBand(input.profile, input.currentRequest);
    // 记忆关闭 / 无价格带 → 基础排序（与确定性基线一致，连续两次调用结果稳定）。
    const ranked = rankByPriceBand(input.candidates, priceBand);
    assertSameCandidateMultiset(input.candidates, ranked);
    return ranked;
  }

  private async readContext(input: {
    visitorId: string;
    conversationId: string;
    intent?: string;
    locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
    summaryLimit: 2;
  }): Promise<MemoryContext> {
    const visitor = await this.deps.visitors.findById(input.visitorId);
    if (!visitor || !hasActiveProfileConsent(visitor)) {
      return { consentActive: false, profile: null, summaries: [] };
    }
    const now = (this.deps.now?.() ?? new Date()).toISOString();
    // 阶段 3 开关关闭 → L2 恒空（阶段 1 行为）。
    const summariesEnabled = this.deps.summaryEnabled !== false;
    const [row, summaries] = await Promise.all([
      this.deps.profiles.get(input.visitorId),
      summariesEnabled && this.deps.summaries
        ? this.deps.summaries.listActive({
            visitorId: input.visitorId,
            ...(input.intent ? { intent: input.intent } : {}),
            locale: input.locale,
            limit: input.summaryLimit,
            now,
          })
        : Promise.resolve<MemorySummary[]>([]),
    ]);
    // L1 白名单字段含「语言」：语言在 visitors，其余在 user_profiles；两者都缺才视为无画像。
    const preferredLocale = visitor.preferredLocale;
    // L1 注入侧 TTL：过期字段不再进入上下文（缺 updatedAt 视为不可验证 → 丢弃）。
    const freshRow = row ? applyProfileTtl(row, new Date(now)) : null;
    const profile: MemoryProfile | null =
      freshRow || preferredLocale
        ? {
            ...(freshRow ?? {}),
            ...(preferredLocale ? { preferredLocale } : {}),
          }
        : null;
    // 防御性再过滤：仅保留与当前意图匹配的摘要，且最多 summaryLimit（§7.8）。
    const selected = Array.isArray(summaries)
      ? summaries
          .filter((summary) => summaryMatchesIntent(summary, input.intent))
          .slice(0, input.summaryLimit)
      : [];
    this.deps.onSummariesLoaded?.({
      count: selected.length,
      intent: input.intent ?? null,
      at: new Date(now),
    });
    return {
      consentActive: true,
      profile,
      summaries: selected,
    };
  }

  private withTimeout<T>(promise: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('memory_read_timeout'));
      }, this.timeoutMs);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error('memory_read_failed'));
        },
      );
    });
  }
}
