/**
 * @ktt/domain-conversation / domain / grounded-facts —— 有据表达的事实与比较。
 *
 * 规则（小二哥智能层 v1 §6.1/§6.2）：
 *  - 事实只能来自工具返回的候选（白名单字段），不得由模型生成；
 *  - 比较结论必须由代码计算（最低价/最近/营业更晚/精确匹配）；
 *  - 每个事实与比较都有稳定 ID，供 Composer 引用与校验。
 */
import type { ChoiceCandidate } from '../ports/index.ts';

export type GroundedFactUnit = 'fen' | 'meter' | 'rating' | 'count' | 'text' | 'boolean';

export interface GroundedFact {
  factId: string;
  candidateId: string;
  field: string;
  label: string;
  value: string | number | boolean;
  unit?: GroundedFactUnit;
}

export type GroundedComparisonKind = 'lowest_price' | 'nearest' | 'open_later' | 'exact_match';

export interface GroundedComparison {
  comparisonId: string;
  kind: GroundedComparisonKind;
  candidateId: string;
  label: string;
  value?: number;
}

/** 允许进入事实层的候选字段（其余一律丢弃，避免模型拿到未定义语义）。 */
export const GROUNDED_FACT_WHITELIST = [
  'title',
  'subtitle',
  'priceFen',
  'distanceMeters',
  'rating',
  'openNow',
  'sellerName',
  'sourcePlatform',
  'roomTypeName',
] as const;

const FIELD_LABELS: Record<string, string> = {
  title: '名称',
  subtitle: '说明',
  priceFen: '价格',
  distanceMeters: '距离',
  rating: '评分',
  openNow: '当前营业',
  sellerName: '卖家',
  sourcePlatform: '来源平台',
  roomTypeName: '房型',
};

const FIELD_UNITS: Record<string, GroundedFactUnit> = {
  priceFen: 'fen',
  distanceMeters: 'meter',
  rating: 'rating',
  openNow: 'boolean',
};

function toFactValue(value: unknown): string | number | boolean | null {
  if (typeof value === 'string') return value.length > 0 ? value : null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value;
  return null;
}

/** 从候选构造事实（只保留白名单字段；不含坐标、联系人、内部 ID）。 */
export function buildGroundedFacts(candidates: readonly ChoiceCandidate[]): GroundedFact[] {
  const facts: GroundedFact[] = [];
  for (const candidate of candidates) {
    for (const field of GROUNDED_FACT_WHITELIST) {
      const raw = field === 'title' || field === 'subtitle' ? candidate[field] : candidate.payload[field];
      const value = toFactValue(raw);
      if (value === null) continue;
      facts.push({
        factId: candidate.id + ':' + field,
        candidateId: candidate.id,
        field,
        label: FIELD_LABELS[field] ?? field,
        value,
        ...(FIELD_UNITS[field] ? { unit: FIELD_UNITS[field] } : {}),
      });
    }
  }
  return facts;
}

/** 确定性比较：只算代码能证明的四种结论。 */
export function buildGroundedComparisons(candidates: readonly ChoiceCandidate[]): GroundedComparison[] {
  const comparisons: GroundedComparison[] = [];
  const priced = candidates.filter((c) => typeof c.payload.priceFen === 'number');
  if (priced.length >= 2) {
    const cheapest = priced.reduce((best, item) =>
      (item.payload.priceFen as number) < (best.payload.priceFen as number) ? item : best,
    );
    comparisons.push({
      comparisonId: 'cmp:lowest_price:' + cheapest.id,
      kind: 'lowest_price',
      candidateId: cheapest.id,
      label: '最低价格',
      value: cheapest.payload.priceFen as number,
    });
  }
  const located = candidates.filter((c) => typeof c.payload.distanceMeters === 'number');
  if (located.length >= 2) {
    const nearest = located.reduce((best, item) =>
      (item.payload.distanceMeters as number) < (best.payload.distanceMeters as number) ? item : best,
    );
    comparisons.push({
      comparisonId: 'cmp:nearest:' + nearest.id,
      kind: 'nearest',
      candidateId: nearest.id,
      label: '最近距离',
      value: nearest.payload.distanceMeters as number,
    });
  }
  const exact = candidates.find((c) => c.payload.exactMatch === true);
  if (exact) {
    comparisons.push({
      comparisonId: 'cmp:exact_match:' + exact.id,
      kind: 'exact_match',
      candidateId: exact.id,
      label: '精确匹配',
    });
  }
  return comparisons;
}
