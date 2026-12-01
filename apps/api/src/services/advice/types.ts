/**
 * @ktt/api / services / advice / types —— 建议「事实包」类型（ARCH 设计：docs/design/advice-personalization.md）。
 *
 * 原则：规则层产出唯一事实来源；LLM 只能组织语言，数字/库存/时效/政策不得由模型生成。
 * 事实包里不放电话、地址、证件、自由文本等 PII。
 */

export type AdviceLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type AdviceTargetType = 'hotel' | 'merchant' | 'product';

export type AdviceUnit = 'fen' | 'minute' | 'day' | 'person' | 'room' | 'count' | 'time' | 'code';

export interface AdviceFact {
  factId: string;
  field: string;
  value: string | number | boolean;
  unit?: AdviceUnit;
  source: string;
  asOf?: string;
  expiresAt?: string;
}

export type AdviceComparisonKind =
  | 'within_budget'
  | 'over_budget'
  | 'capacity_fit'
  | 'preference_match'
  | 'policy_warning'
  | 'freshness_warning';

export interface AdviceComparison {
  comparisonId: string;
  kind: AdviceComparisonKind;
  result: boolean;
  factIds: string[];
  labelCode: string;
}

export interface AdviceFreshness {
  source: string;
  asOf: string | null;
  expiresAt: string | null;
}

export interface AdviceAudience {
  headcount?: number;
  guestCount?: number;
  roomCount?: number;
  budgetFen?: number;
  checkIn?: string;
  checkOut?: string;
  preferenceTags: string[];
}

export interface AdviceFactPack {
  schemaVersion: 'advice-facts-v1';
  target: { type: AdviceTargetType; id: string; title: string };
  locale: AdviceLocale;
  generatedAt: string;
  freshness: AdviceFreshness[];
  audience: AdviceAudience;
  facts: AdviceFact[];
  comparisons: AdviceComparison[];
  allowedEntityIds: string[];
  fallbackTemplate: {
    templateId: string;
    variables: Record<string, string | number | boolean>;
  };
}

export interface AdviceClaim {
  text: string;
  factIds: string[];
  comparisonIds: string[];
}

export type AdviceReasonCode =
  | 'disabled'
  | 'budget_exceeded'
  | 'timeout'
  | 'provider_error'
  | 'invalid_output'
  | 'stale_source';

export interface AdvicePersonalizeResult {
  text: string;
  claims: AdviceClaim[];
  suggestedEntityIds: string[];
  mode: 'llm' | 'rule_fallback';
  reasonCode?: AdviceReasonCode;
  factsVersion: string;
  generatedAt: string;
}
