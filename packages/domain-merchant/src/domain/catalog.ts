/**
 * @ktt/domain-merchant / domain / catalog —— 订阅套餐、三语完整性与商家状态规则（ARCH_SPEC §6.2 / §7.4）
 */
import { KttError } from '@ktt/contracts';
import type { Locale, PriceBand, RecordStatus, SubscriptionPlanCode } from '../ports/index.ts';

export const ALL_LOCALES: readonly Locale[] = ['zh-CN', 'ru-RU', 'kk-KZ'] as const;
export const PRICE_BANDS: readonly PriceBand[] = ['budget', 'mid', 'premium'] as const;

export interface SubscriptionPlan {
  code: SubscriptionPlanCode;
  amountFen: number;
  periodDays: number;
}

/** 订阅套餐价格（ARCH_SPEC §6.2 merchant_subscriptions.plan_code）。 */
export const SUBSCRIPTION_PLANS: Record<SubscriptionPlanCode, SubscriptionPlan> = {
  basic_99: { code: 'basic_99', amountFen: 9900, periodDays: 30 },
  priority_199: { code: 'priority_199', amountFen: 19900, periodDays: 30 },
  premium_299: { code: 'premium_299', amountFen: 29900, periodDays: 30 },
};

/** 三语缺失清单（§10.4 三语言一致性）。 */
export function missingLocales(translations: Array<{ locale: Locale }>): Locale[] {
  const present = new Set<Locale>(translations.map((translation) => translation.locale));
  return ALL_LOCALES.filter((locale) => !present.has(locale));
}

export function assertUniqueLocales(translations: Array<{ locale: Locale }>): void {
  const seen = new Set<Locale>();
  for (const translation of translations) {
    if (seen.has(translation.locale)) {
      throw new KttError('KTT_1000', '同一语言的内容重复提交', { locale: translation.locale });
    }
    seen.add(translation.locale);
  }
}

/** 已归档商家不可再修改（§7.5 软删除）。 */
export function assertMerchantMutable(status: RecordStatus): void {
  if (status === 'archived') {
    throw new KttError('KTT_2003', '商家已归档，不允许该操作', { status });
  }
}

/** 选择指定语言内容：locale -> zh-CN -> 首条。 */
export function pickTranslation<T extends { locale: Locale }>(translations: T[], locale: Locale): T | null {
  return (
    translations.find((translation) => translation.locale === locale) ??
    translations.find((translation) => translation.locale === 'zh-CN') ??
    translations[0] ??
    null
  );
}

/** 两点球面距离（米）；用于 GET /merchants 的 distanceMeters。 */
export function haversineMeters(
  latitudeA: number,
  longitudeA: number,
  latitudeB: number,
  longitudeB: number,
): number {
  const earthRadius = 6371000;
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const deltaLat = toRadians(latitudeB - latitudeA);
  const deltaLng = toRadians(longitudeB - longitudeA);
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(toRadians(latitudeA)) * Math.cos(toRadians(latitudeB)) * Math.sin(deltaLng / 2) ** 2;
  return Math.round(2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(a))));
}
