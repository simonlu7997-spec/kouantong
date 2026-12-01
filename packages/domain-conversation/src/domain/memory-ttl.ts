/**
 * @ktt/domain-conversation / domain / memory-ttl —— 画像事实的短 TTL 策略。
 *
 * 设计原则（docs/MEMORY_GOVERNANCE.md §2.2）：
 *  - 情境型偏好（最近住哪、最近买什么、最近吃什么）只保留短期，过期后不再返回；
 *  - 稳定偏好（价格带、沟通语言、常用路线、车型）保留更久，但仍会过期；
 *  - 过期不等于删除：行保留（可审计），只是不再出现在 /me/memories 与注入上下文里。
 */
import type { MemoryFactKey } from '../ports/index.ts';

/** 各事实键的保留天数（自 observedAt 起算）。 */
export const MEMORY_FACT_TTL_DAYS: Readonly<Record<MemoryFactKey, number>> = {
  route: 90,
  vehicle_type: 180,
  price_band: 365,
  communication_preference: 365,
  // 情境型：短期
  hotel_preference: 30,
  shopping_preference: 30,
  dining_preference: 30,
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function ttlMsForFact(factKey: MemoryFactKey): number {
  return MEMORY_FACT_TTL_DAYS[factKey] * MS_PER_DAY;
}

/** 事实是否已过期（按 observedAt + 该键的 TTL）。 */
export function isFactExpired(
  fact: { factKey: MemoryFactKey; observedAt: Date },
  now: Date,
): boolean {
  const observed = fact.observedAt.getTime();
  if (!Number.isFinite(observed)) return true;
  return now.getTime() - observed > ttlMsForFact(fact.factKey);
}

/**
 * L1 注入侧 TTL：user_profiles 只有单个 updated_at，没有按字段的时间戳。
 * 因此按「该字段对应的 TTL」统一判断；任一写入都会刷新整行时间，属于已知近似。
 * 缺 updatedAt 时按「不可验证新鲜度」处理 → 丢弃字段（隐私优先，fail-closed）。
 */
export interface ProfileLike {
  routeText?: string | null;
  vehicleType?: string | null;
  priceBand?: 'budget' | 'mid' | 'premium' | null;
  visitFrequency?: string | null;
  preferences?: Record<string, unknown>;
  updatedAt?: string | Date | null;
}

export function applyProfileTtl<T extends ProfileLike>(profile: T, now: Date): T {
  const updatedRaw = profile.updatedAt;
  const updatedAt = updatedRaw instanceof Date ? updatedRaw : updatedRaw ? new Date(updatedRaw) : null;
  const fresh = (days: number): boolean =>
    updatedAt !== null &&
    Number.isFinite(updatedAt.getTime()) &&
    now.getTime() - updatedAt.getTime() <= days * MS_PER_DAY;

  const result: T = { ...profile };
  if (profile.routeText && !fresh(MEMORY_FACT_TTL_DAYS.route)) delete result.routeText;
  if (profile.vehicleType && !fresh(MEMORY_FACT_TTL_DAYS.vehicle_type)) delete result.vehicleType;
  if (profile.priceBand && !fresh(MEMORY_FACT_TTL_DAYS.price_band)) delete result.priceBand;
  if (profile.visitFrequency && !fresh(MEMORY_FACT_TTL_DAYS.communication_preference)) delete result.visitFrequency;
  if (profile.preferences && Object.keys(profile.preferences).length > 0) {
    if (!fresh(MEMORY_FACT_TTL_DAYS.communication_preference)) delete result.preferences;
  }
  return result;
}

/** 过滤掉过期事实（保持原顺序）。 */
export function filterUnexpiredFacts<T extends { factKey: MemoryFactKey; observedAt: Date }>(
  facts: readonly T[],
  now: Date,
): T[] {
  return facts.filter((fact) => !isFactExpired(fact, now));
}
