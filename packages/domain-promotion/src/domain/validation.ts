/**
 * @ktt/domain-promotion / domain —— 推广投放领域规则（ARCH_SPEC_redesign_v2 §6.2）
 */
import { H5_ROUTES, PROMOTION_PLACEMENTS, type PromotionPlacement, type PromotionTargetType } from '@ktt/contracts';

export const REQUIRED_LOCALES = ['zh-CN', 'ru-RU', 'kk-KZ'] as const;

export interface PromotionTranslationInput {
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  sponsorLabel: string;
  title: string;
  subtitle?: string | null;
  ctaLabel: string;
}

/** 发布/保存推广前校验三语齐全：返回缺失的 locale 列表。 */
export function missingLocales(translations: readonly { locale: string }[]): string[] {
  const present = new Set(translations.map((t) => t.locale));
  return REQUIRED_LOCALES.filter((locale) => !present.has(locale));
}

/** 投放位是否合法。 */
export function isPlacement(value: string): value is PromotionPlacement {
  return (PROMOTION_PLACEMENTS as readonly string[]).includes(value);
}

/** 站内跳转目标是否落在五屏白名单（仅允许五屏路由 + 白名单 query）。 */
export function isAllowedAppTarget(value: string): boolean {
  const path = value.split('?')[0] ?? '';
  const query = value.includes('?') ? value.slice(value.indexOf('?') + 1) : '';
  const allowed = Object.values(H5_ROUTES) as readonly string[];
  return allowed.includes(path) && (query.length === 0 || !/[\s<>"]/.test(query));
}

/** 落地目标校验：external_url 必须 HTTPS；app_target 必须站内五屏白名单。 */
export function isAllowedTarget(targetType: PromotionTargetType, targetValue: string): boolean {
  if (targetType === 'external_url') return targetValue.startsWith('https://');
  if (targetType === 'app_target') return isAllowedAppTarget(targetValue);
  return false;
}

/** 时间窗：ends_at 必须晚于 starts_at。 */
export function isValidTimeWindow(startsAt: Date, endsAt: Date): boolean {
  return endsAt.getTime() > startsAt.getTime();
}
