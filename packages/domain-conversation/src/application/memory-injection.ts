/**
 * @ktt/domain-conversation / application / memory-injection —— 白名单记忆注入与优先级合并（任务 28 / ARCH_SPEC §4.1 模块 11）。
 *
 * 注入优先级（冻结）：当前用户表达 > L0（会话消息/槽位）> L1（画像）> L2（摘要）。
 * 硬边界：
 *  - L1/L2 只产生「非事务提示」，绝不填充日期、数量、规格、金额、库存、订单状态等交易关键槽位；
 *  - 价格、库存、可订性、订单状态、支付金额、商家联系方式等业务事实只由确定性工具与数据库提供；
 *  - 注入内容不含访客/会话 ID、手机号、支付宝标识或完整订单记录。
 */
import { MEMORY_SUMMARY_LIMIT } from './memory-gate.ts';
import {
  ConversationDomainError,
  type MemoryContext,
  type MemoryProfile,
  type MemoryPromptSection,
  type MemorySummary,
  type PriceBand,
} from '../ports/index.ts';

export type SlotValue = string | number | boolean | null;
export type SlotValues = Record<string, SlotValue>;

/** 交易关键槽位（不允许由任何历史记忆写入；只能来自本轮明确表达或确定性工具）。 */
export const MEMORY_FORBIDDEN_SLOT_KEYS: ReadonlySet<string> = new Set([
  'checkIn',
  'checkOut',
  'roomCount',
  'guestCount',
  'priceMaxFen',
  'budgetMaxFen',
  'priceMinFen',
  'quantity',
  'neededBy',
  'orderNo',
  'contactPhone',
  'selectedChoiceId',
  'paymentAmountFen',
  'stock',
  'availability',
  'orderStatus',
  'price',
]);

/** L1 preferences 白名单顶层键（设计 §3.2）；其余键一律裁剪丢弃。 */
export const MEMORY_PREFERENCE_WHITELIST_KEYS: ReadonlySet<string> = new Set([
  'schemaVersion',
  'routes',
  'hotel',
  'shopping',
  'dining',
  'communication',
]);

function isFilled(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  return true;
}

/**
 * 槽位合并优先级：当前用户表达 > L0 会话槽位。
 * 记忆（L1/L2）不参与槽位填充，因此天然低于 L0。
 */
export function mergeSlotsWithPriority(currentSlots: SlotValues, l0Slots: SlotValues): SlotValues {
  const merged: SlotValues = {};
  for (const key of new Set([...Object.keys(l0Slots), ...Object.keys(currentSlots)])) {
    const current = currentSlots[key];
    const previous = l0Slots[key];
    if (isFilled(current)) {
      merged[key] = current as SlotValue;
    } else if (isFilled(previous)) {
      merged[key] = previous as SlotValue;
    }
  }
  return merged;
}

/** 只保留白名单顶层键，返回新对象（不改写入参）。 */
export function pickWhitelistedPreferences(
  preferences: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!preferences || typeof preferences !== 'object') return undefined;
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(preferences)) {
    if (MEMORY_PREFERENCE_WHITELIST_KEYS.has(key) && value !== undefined) picked[key] = value;
  }
  return Object.keys(picked).length > 0 ? picked : undefined;
}

function collectKeys(value: unknown, keys: Set<string>, depth = 0): void {
  if (depth > 6 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) collectKeys(entry, keys, depth + 1);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    keys.add(key);
    collectKeys(entry, keys, depth + 1);
  }
}

/**
 * 防御性不变量：注入给分类器的记忆提示不得携带任何交易关键键。
 * 该断言把「L2 不得直接填充交易关键槽位」变成可执行约束（§4.1 模块 11）。
 */
export function assertMemorySectionHasNoTransactionFacts(
  section: MemoryPromptSection | undefined,
): void {
  if (!section) return;
  const keys = new Set<string>();
  collectKeys(section, keys);
  const violations = [...keys].filter((key) => MEMORY_FORBIDDEN_SLOT_KEYS.has(key));
  if (violations.length > 0) {
    throw new ConversationDomainError('KTT_9000', '记忆注入包含交易关键字段，已拒绝', {
      violations,
    });
  }
}

/** 组装 L1 画像白名单子集（未定义字段不出现；不复制未知键）。 */
export function buildProfileHint(profile: MemoryProfile | null): MemoryPromptSection['profile'] {
  if (!profile) return undefined;
  const hint: NonNullable<MemoryPromptSection['profile']> = {};
  if (profile.preferredLocale) hint.preferredLocale = profile.preferredLocale;
  if (isFilled(profile.routeText)) hint.routeText = String(profile.routeText);
  if (isFilled(profile.vehicleType)) hint.vehicleType = String(profile.vehicleType);
  if (isFilled(profile.priceBand)) hint.priceBand = profile.priceBand as PriceBand;
  if (isFilled(profile.visitFrequency)) hint.visitFrequency = String(profile.visitFrequency);
  const preferences = pickWhitelistedPreferences(profile.preferences);
  if (preferences) hint.preferences = preferences;
  return Object.keys(hint).length > 0 ? hint : undefined;
}

/** L2 摘要裁剪：最多 2 条、未过期、非空文本、不携带结构化业务事实键。 */
export function selectSummaries(
  summaries: readonly MemorySummary[],
  now: Date,
  limit = MEMORY_SUMMARY_LIMIT,
): MemorySummary[] {
  return summaries
    .filter((summary) => {
      if (!isFilled(summary.text)) return false;
      const expiresAt = Date.parse(summary.expiresAt);
      return Number.isFinite(expiresAt) ? expiresAt > now.getTime() : false;
    })
    .slice(0, limit);
}

export function buildMemoryPromptSection(
  memory: MemoryContext,
  now: Date,
): MemoryPromptSection | undefined {
  if (!memory.consentActive) return undefined;
  const profile = buildProfileHint(memory.profile);
  const summaries = selectSummaries(memory.summaries, now).map((summary) => ({
    intent: summary.intent,
    text: summary.text,
  }));
  if (!profile && summaries.length === 0) return undefined;
  const section: MemoryPromptSection = {};
  if (profile) section.profile = profile;
  if (summaries.length > 0) section.summaries = summaries;
  return section;
}

export interface MemoryInjectionInput {
  memory: MemoryContext;
  /** 本轮已归一槽位（当前用户表达）。 */
  currentSlots: SlotValues;
  /** 会话既有槽位（L0）；本轮缺省时回退。 */
  l0Slots: SlotValues;
  now?: Date;
}

export interface MemoryInjection {
  /** 合并后的槽位：当前表达 > L0；记忆不参与。 */
  slots: SlotValues;
  /** 注入分类器的白名单记忆提示；无有效同意时为 undefined。 */
  section: MemoryPromptSection | undefined;
  /** 供排序使用的 L1 画像（仅同意有效时非空）。 */
  profile: MemoryProfile | null;
  summaryCount: number;
}

/** 编排层唯一注入入口：产出槽位、分类器提示与排序画像，并校验交易关键字段边界。 */
export function injectMemory(input: MemoryInjectionInput): MemoryInjection {
  const slots = mergeSlotsWithPriority(input.currentSlots, input.l0Slots);
  const section = buildMemoryPromptSection(input.memory, input.now ?? new Date());
  assertMemorySectionHasNoTransactionFacts(section);
  return {
    slots,
    section,
    profile: input.memory.consentActive ? input.memory.profile : null,
    summaryCount: section?.summaries?.length ?? 0,
  };
}
