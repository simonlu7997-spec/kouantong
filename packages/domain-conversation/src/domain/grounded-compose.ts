/**
 * @ktt/domain-conversation / domain / grounded-compose —— 有据表达的确定性校验。
 *
 * 模型可以解释/比较/推荐，但每个事实性 claim 必须引用工具生成的证据；
 * 任一条不满足，整条生成结果废弃，回退模板（不能只删可疑句后继续显示）。
 */
import type { ChoiceCandidate } from '../ports/index.ts';
import type { GroundedComparison, GroundedFact } from './grounded-facts.ts';

export type SupportedLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';

export interface GroundedComposeClaim {
  text: string;
  evidenceFactIds: string[];
  comparisonIds?: string[];
}

export interface GroundedComposeResult {
  locale: string;
  sentences: string[];
  claims: GroundedComposeClaim[];
}

export type ComposeValidationCode =
  | 'ok'
  | 'too_long'
  | 'too_many_sentences'
  | 'markdown_forbidden'
  | 'url_forbidden'
  | 'contact_forbidden'
  | 'missing_evidence'
  | 'unknown_evidence'
  | 'unsupported_number'
  | 'unsupported_superlative'
  | 'unknown_candidate'
  | 'locale_mismatch';

export interface ComposeValidationInput {
  result: GroundedComposeResult;
  facts: readonly GroundedFact[];
  comparisons: readonly GroundedComparison[];
  candidates: readonly ChoiceCandidate[];
  locale: SupportedLocale;
}

export type ComposeValidation =
  | { ok: true; code: 'ok' }
  | { ok: false; code: Exclude<ComposeValidationCode, 'ok'>; details: Record<string, unknown> };

const MAX_CHARS = 360;
const MAX_SENTENCES = 3;

const SUPERLATIVE_PATTERNS: Array<{ pattern: RegExp; kind: GroundedComparison['kind'] }> = [
  { pattern: /最便宜|最低价|самый дешёв|самый дешев|ең арзан/i, kind: 'lowest_price' },
  { pattern: /最近|ближе всех|ең жақын/i, kind: 'nearest' },
];

function allText(result: GroundedComposeResult): string {
  return [...result.sentences, ...result.claims.map((claim) => claim.text)].join(' ');
}

function numbersIn(text: string): number[] {
  return (text.match(/-?\d+(?:\.\d+)?/g) ?? []).map((raw) => Number(raw)).filter((value) => Number.isFinite(value));
}

function allowedNumbers(comparisons: readonly GroundedComparison[], referencedFacts: GroundedFact[]): Set<number> {
  const allowed = new Set<number>();
  const add = (value: unknown): void => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    allowed.add(value);
    if (Number.isInteger(value) && value % 1 === 0) allowed.add(value / 100);
    allowed.add(Math.round(value * 100) / 100);
  };
  for (const fact of referencedFacts) {
    add(fact.value);
    if (fact.unit === 'fen' && typeof fact.value === 'number') {
      allowed.add(fact.value / 100);
      allowed.add(Math.round((fact.value / 100) * 100) / 100);
    }
  }
  for (const comparison of comparisons) add(comparison.value);
  return allowed;
}

function hasRequiredScript(text: string, locale: SupportedLocale): boolean {
  if (locale === 'zh-CN') return /[\u4e00-\u9fa5]/.test(text);
  return /[\u0400-\u04FF]/.test(text);
}

/** 确定性校验：任一条不满足即整条废弃并回退模板。 */
export function validateGroundedComposeResult(input: ComposeValidationInput): ComposeValidation {
  const { result, facts, comparisons, candidates, locale } = input;
  const text = allText(result).trim();

  if (text.length === 0) return { ok: false, code: 'missing_evidence', details: { reason: 'empty_output' } };
  if (text.length > MAX_CHARS) return { ok: false, code: 'too_long', details: { length: text.length } };
  if (result.sentences.length > MAX_SENTENCES) {
    return { ok: false, code: 'too_many_sentences', details: { sentences: result.sentences.length } };
  }
  if (/\*\*|^#{1,6}\s|\u0060{3}|_\w+_/.test(text)) {
    return { ok: false, code: 'markdown_forbidden', details: {} };
  }
  if (/https?:\/\/|www\./i.test(text)) return { ok: false, code: 'url_forbidden', details: {} };
  if (/\+?\d[\d\s-]{8,}\d/.test(text) || /@[\w.-]+\.[a-z]{2,}/i.test(text)) {
    return { ok: false, code: 'contact_forbidden', details: {} };
  }
  if (!hasRequiredScript(text, locale)) return { ok: false, code: 'locale_mismatch', details: { locale } };

  const factById = new Map(facts.map((fact) => [fact.factId, fact]));
  const comparisonById = new Map(comparisons.map((item) => [item.comparisonId, item]));
  const candidateTitles = new Set(candidates.map((candidate) => candidate.title));

  if (result.claims.length === 0) return { ok: false, code: 'missing_evidence', details: { reason: 'no_claims' } };

  const referencedFacts: GroundedFact[] = [];
  const referencedComparisons: GroundedComparison[] = [];

  for (const claim of result.claims) {
    if (claim.text.trim().length === 0) return { ok: false, code: 'missing_evidence', details: { reason: 'empty_claim' } };
    if (claim.evidenceFactIds.length === 0) {
      return { ok: false, code: 'missing_evidence', details: { claim: claim.text } };
    }
    for (const factId of claim.evidenceFactIds) {
      const fact = factById.get(factId);
      if (!fact) return { ok: false, code: 'unknown_evidence', details: { factId } };
      referencedFacts.push(fact);
    }
    for (const comparisonId of claim.comparisonIds ?? []) {
      const comparison = comparisonById.get(comparisonId);
      if (!comparison) return { ok: false, code: 'unknown_evidence', details: { comparisonId } };
      referencedComparisons.push(comparison);
    }
  }

  // 数字必须来自被引用的事实/比较（允许分→元的换算）。
  const allowed = allowedNumbers(comparisons, referencedFacts);
  for (const value of numbersIn(text)) {
    if (!allowed.has(value) && !allowed.has(Math.round(value * 100) / 100)) {
      return { ok: false, code: 'unsupported_number', details: { value } };
    }
  }

  // 绝对化措辞必须有匹配的比较类型。
  for (const { pattern, kind } of SUPERLATIVE_PATTERNS) {
    if (pattern.test(text)) {
      const hasKind = referencedComparisons.some((comparison) => comparison.kind === kind);
      if (!hasKind) return { ok: false, code: 'unsupported_superlative', details: { kind } };
    }
  }

  // 不得引入候选之外的商家/商品名（粗判：出现「XX店/酒店/宾馆」但不在候选标题中）。
  const namePattern = /([\u4e00-\u9fa5A-Za-z]{2,12}(?:酒店|宾馆|旅馆|餐厅|商店|超市|药店))/g;
  for (const match of text.matchAll(namePattern)) {
    const name = match[1] ?? '';
    const known = [...candidateTitles].some((title) => title.includes(name) || name.includes(title));
    if (!known) return { ok: false, code: 'unknown_candidate', details: { name } };
  }

  return { ok: true, code: 'ok' };
}
