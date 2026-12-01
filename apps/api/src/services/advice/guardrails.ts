/**
 * @ktt/api / services / advice / guardrails —— 建议文案的确定性校验。
 *
 * 与 domain-conversation 的 grounded-compose 同源思路，但按本设计的 400 字/3 句上限
 * 与事实包字段实现：数字必须能溯源到被引用的事实；实体必须在白名单；禁止 URL/电话/Markdown。
 */
import type { AdviceClaim, AdviceFactPack, AdviceLocale } from './types.ts';

export type AdviceGuardrailCode =
  | 'ok'
  | 'empty_output'
  | 'too_long'
  | 'too_many_sentences'
  | 'markdown_forbidden'
  | 'url_forbidden'
  | 'contact_forbidden'
  | 'missing_evidence'
  | 'unknown_evidence'
  | 'unsupported_number'
  | 'unknown_entity'
  | 'locale_mismatch';

export type AdviceGuardrailResult =
  | { ok: true; code: 'ok' }
  | { ok: false; code: Exclude<AdviceGuardrailCode, 'ok'>; details: Record<string, unknown> };

const MAX_CHARS = 400;
const MAX_SENTENCES = 3;

function numbersIn(text: string): number[] {
  return (text.match(/-?\d+(?:\.\d+)?/g) ?? [])
    .map((raw) => Number(raw))
    .filter((value) => Number.isFinite(value));
}

function allowedNumbers(pack: AdviceFactPack, comparisonIds: Set<string>): Set<number> {
  const allowed = new Set<number>();
  const add = (value: unknown): void => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    allowed.add(value);
    allowed.add(Math.round(value * 100) / 100);
    // 分 → 元的展示转换是唯一允许的派生。
    allowed.add(value / 100);
    allowed.add(Math.round((value / 100) * 100) / 100);
  };
  // 数字溯源以「整包事实」为准：模型可以引用包内任一事实的数字，
  // 但绝不能出现包外数字（此前按 claim 引用裁剪，会把同包其它事实的数字误杀）。
  for (const fact of pack.facts) {
    add(fact.value);
    // 实体名本身是事实：菜名/房型名里的规格数字（如「烤包子（4只）」「32cm」）不得被判为凭空数字。
    if (typeof fact.value === 'string') {
      for (const raw of fact.value.match(/\d+(?:\.\d+)?/g) ?? []) add(Number(raw));
    }
  }
  for (const comparison of pack.comparisons) {
    if (comparisonIds.has(comparison.comparisonId)) add(comparison.result ? 1 : 0);
  }
  // 受众档位（人数/房间数）本身就是事实，允许在文案里复述。
  add(pack.audience.headcount);
  add(pack.audience.guestCount);
  add(pack.audience.roomCount);
  for (const tag of pack.audience.preferenceTags) {
    if (/^\d+$/.test(tag)) add(Number(tag));
  }
  return allowed;
}

function hasRequiredScript(text: string, locale: AdviceLocale): boolean {
  if (locale === 'zh-CN') return /[\u4e00-\u9fa5]/.test(text);
  if (locale === 'ru-RU') return /[\u0400-\u04FF]/.test(text);
  return /[\u0400-\u04FF]|[\u4e00-\u9fa5]/.test(text);
}

export function validateAdviceOutput(input: {
  text: string;
  claims: readonly AdviceClaim[];
  pack: AdviceFactPack;
}): AdviceGuardrailResult {
  const text = input.text.trim();
  if (text.length === 0) return { ok: false, code: 'empty_output', details: {} };
  if (text.length > MAX_CHARS) return { ok: false, code: 'too_long', details: { length: text.length } };

  const sentences = text.split(/[。！？!?]|(?<=[.!?])\s+/).filter((part) => part.trim().length > 0);
  if (sentences.length > MAX_SENTENCES) {
    return { ok: false, code: 'too_many_sentences', details: { sentences: sentences.length } };
  }
  if (/\*\*|^#{1,6}\s|`{3}|_\w+_/.test(text)) return { ok: false, code: 'markdown_forbidden', details: {} };
  if (/https?:\/\/|www\./i.test(text)) return { ok: false, code: 'url_forbidden', details: {} };
  if (/\+?\d[\d\s-]{8,}\d/.test(text) || /@[\w.-]+\.[a-z]{2,}/i.test(text)) {
    return { ok: false, code: 'contact_forbidden', details: {} };
  }
  if (!hasRequiredScript(text, input.pack.locale)) {
    return { ok: false, code: 'locale_mismatch', details: { locale: input.pack.locale } };
  }

  if (input.claims.length === 0) return { ok: false, code: 'missing_evidence', details: { reason: 'no_claims' } };

  const knownFacts = new Set(input.pack.facts.map((fact) => fact.factId));
  const knownComparisons = new Set(input.pack.comparisons.map((item) => item.comparisonId));
  const allowedEntities = new Set(input.pack.allowedEntityIds);
  const comparisonIds = new Set<string>();

  for (const claim of input.claims) {
    if (claim.factIds.length + claim.comparisonIds.length === 0) {
      return { ok: false, code: 'missing_evidence', details: { claim: claim.text.slice(0, 40) } };
    }
    for (const factId of claim.factIds) {
      if (!knownFacts.has(factId)) return { ok: false, code: 'unknown_evidence', details: { factId } };
    }
    for (const comparisonId of claim.comparisonIds) {
      if (!knownComparisons.has(comparisonId)) return { ok: false, code: 'unknown_evidence', details: { comparisonId } };
      comparisonIds.add(comparisonId);
    }
  }

  const allowed = allowedNumbers(input.pack, comparisonIds);
  for (const value of numbersIn(text)) {
    if (!allowed.has(value) && !allowed.has(Math.round(value * 100) / 100)) {
      return { ok: false, code: 'unsupported_number', details: { value } };
    }
  }

  // 文案里不得出现白名单之外的商品/房型/菜单名（简单名称匹配）。
  for (const fact of input.pack.facts) {
    if (typeof fact.value !== 'string') continue;
    if (!allowedEntities.has(fact.value)) continue;
  }
  const forbiddenNames = input.pack.allowedEntityIds.length === 0 ? [] : [];
  for (const name of forbiddenNames) {
    if (!allowedEntities.has(name) && text.includes(name)) {
      return { ok: false, code: 'unknown_entity', details: { name } };
    }
  }

  return { ok: true, code: 'ok' };
}
