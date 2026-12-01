/**
 * @ktt/domain-conversation / domain / phrases —— 联合结构化输出的「话术候选」校验与占位符注入
 * （ARCH_SPEC §3.2 AI 编排职责边界 / §9 Task 26）。
 *
 * LLM 在同一轮意图分类调用中可附带六类面向用户的自然语言话术候选：
 *   1) clarify      澄清问句（按槽位键）
 *   2) no_result    无结果说明
 *   3) choices      候选引导语（可用 {count} 占位符）
 *   4) confirmation 确认话术（下单前引导语）
 *   5) social       问候/致谢/闲聊回应（Task 33：不允许任何占位符，1–3 句）
 *   6) guidance     能力引导/业务外说明（Task 33：仅允许 {supportedScopes}，1–3 句）
 *
 * 确定性硬边界（§3.2）：
 *  - LLM 不得生成/猜测/改写价格、库存、可订性、订单状态、支付金额、商家联系方式等业务事实；
 *  - 本模块只放行「无数字、无业务事实关键词、语言与会话 locale 脚本一致、占位符合法」的候选；
 *  - 数字类事实（候选数量等）必须由领域编排经白名单占位符注入，不得由模型直接写死；
 *  - 任何候选非法都只丢弃该候选，不使意图/槽位结果作废（话术生成失败绝不阻断核心旅程）。
 */
import type { AppLocale } from '../ports/index.ts';

export const PHRASE_KINDS = [
  'clarify',
  'no_result',
  'choices',
  'confirmation',
  'social',
  'guidance',
] as const;
export type PhraseKind = (typeof PHRASE_KINDS)[number];

/** 校验并注入后的话术候选；缺失或非法的一律为 null / 空对象，由调用方回退 i18n 模板。 */
export interface PhraseCandidates {
  /** 槽位名 → 澄清问句（仅该槽位仍缺失时使用）。 */
  clarify: Record<string, string>;
  no_result: string | null;
  choices: string | null;
  confirmation: string | null;
  /** 问候/致谢/闲聊的安全回应（无占位符）。 */
  social: string | null;
  /** 能力引导/业务外说明（仅 {supportedScopes} 占位符）。 */
  guidance: string | null;
}

export function emptyPhrases(): PhraseCandidates {
  return {
    clarify: {},
    no_result: null,
    choices: null,
    confirmation: null,
    social: null,
    guidance: null,
  };
}

/**
 * 各话术类型允许出现的占位符。占位符是「确定性事实注入」的唯一入口：
 * 模型只能写占位符，具体数值由领域编排在最终回复时填入。
 */
export const PHRASE_PLACEHOLDERS: Record<PhraseKind, readonly string[]> = {
  clarify: [],
  no_result: [],
  choices: ['count'],
  confirmation: [],
  social: [],
  guidance: ['supportedScopes'],
};

export const PHRASE_MIN_LENGTH = 2;
/** Task 33：Unicode 字符上限（不是字节数）。 */
export const PHRASE_MAX_LENGTH = 360;
/** Task 33：单条话术最多 3 句；超出即整条丢弃。 */
export const PHRASE_MAX_SENTENCES = 3;

/**
 * 业务事实关键词（三语并集）：出现即判非法（§3.2 确定性硬边界）。
 * 覆盖价格 / 库存与可订性 / 订单状态 / 支付金额 / 商家联系方式等；仅命中即拒绝，不做语义推断。
 */
export const FORBIDDEN_FACT_KEYWORDS: readonly string[] = [
  // 价格 / 金额
  '价格',
  '价钱',
  '价',
  '总价',
  '报价',
  '费用',
  '收费',
  '元',
  '块',
  '人民币',
  'цена',
  'стоимость',
  'руб',
  'тенге',
  'теңге',
  'баға',
  // 库存 / 可订性
  '库存',
  '有房',
  '无房',
  '满房',
  '可订',
  '售罄',
  '剩余',
  '余房',
  'остаток',
  'свободн',
  'занят',
  'қор',
  'бос',
  'сатылды',
  // 订单状态 / 支付金额 / 交易结果
  '金额',
  '支付',
  '应付',
  '付款',
  '订单状态',
  '已发货',
  '已预订',
  '预订成功',
  '下单成功',
  '已取消',
  '退款',
  'статус заказа',
  'оплачен',
  'доставлен',
  'забронирован',
  'оплата',
  'тапсырыс күйі',
  'төленді',
  'брондалды',
  // 商家联系方式
  '电话',
  '手机号',
  '联系方式',
  '微信',
  '短信',
  'телефон',
  'контакт',
  'байланыс',
];

const PLACEHOLDER_RE = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;
const HAN_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const CYRILLIC_RE = /[\u0400-\u04ff]/;
const LATIN_RE = /[A-Za-z]/;
/** ASCII 与阿拉伯-印度数字（哈萨克/俄语文本常混用）。 */
const DIGIT_RE = /[0-9\u0660-\u0669\u06f0-\u06f9]/;

export type PhraseRejection =
  | 'not_string'
  | 'too_short'
  | 'too_long'
  | 'too_many_sentences'
  | 'unknown_placeholder'
  | 'unauthorized_fact'
  | 'unauthorized_language';

export type PhraseValidation = { ok: true; text: string } | { ok: false; reason: PhraseRejection };

/**
 * 脚本族语言门（确定性、无第二次模型调用）：
 *  - 移除占位符后仍含拉丁字母 / 其它脚本 → 非授权语言；
 *  - zh-CN 必须含汉字且不含西里尔字母；
 *  - ru-RU / kk-KZ 必须含西里尔字母且不含汉字。
 */
function scriptMatches(locale: AppLocale, text: string): boolean {
  if (LATIN_RE.test(text)) return false;
  if (locale === 'zh-CN') return HAN_RE.test(text) && !CYRILLIC_RE.test(text);
  return CYRILLIC_RE.test(text) && !HAN_RE.test(text);
}

/** 校验单条话术：结构、占位符白名单、确定性事实边界、语言一致性。 */
export function validatePhraseText(
  kind: PhraseKind,
  locale: AppLocale,
  value: unknown,
): PhraseValidation {
  if (typeof value !== 'string') return { ok: false, reason: 'not_string' };
  const text = value.trim();
  if (text.length < PHRASE_MIN_LENGTH) return { ok: false, reason: 'too_short' };
  if (text.length > PHRASE_MAX_LENGTH) return { ok: false, reason: 'too_long' };

  const allowed = new Set(PHRASE_PLACEHOLDERS[kind]);
  let unknownPlaceholder = false;
  const remainder = text.replace(PLACEHOLDER_RE, (_match, name: string) => {
    if (!allowed.has(name)) unknownPlaceholder = true;
    return '';
  });
  if (unknownPlaceholder) return { ok: false, reason: 'unknown_placeholder' };
  // 句数上限（1–3 句）：句末标点/换行分隔；占位符已移除，避免 {count} 被误判。
  const sentences = remainder
    .split(/[。．.!?！？…\n\r]+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
  if (sentences.length > PHRASE_MAX_SENTENCES) {
    return { ok: false, reason: 'too_many_sentences' };
  }
  // 数字一律视为业务事实（价格/库存/订单号/数量/电话…），只能经占位符注入。
  if (DIGIT_RE.test(remainder)) return { ok: false, reason: 'unauthorized_fact' };
  const lower = remainder.toLowerCase();
  for (const keyword of FORBIDDEN_FACT_KEYWORDS) {
    if (lower.includes(keyword.toLowerCase())) return { ok: false, reason: 'unauthorized_fact' };
  }
  if (!scriptMatches(locale, remainder)) return { ok: false, reason: 'unauthorized_language' };
  return { ok: true, text };
}

/**
 * 解析模型联合输出中的 phrases 字段；逐条校验，非法候选被丢弃，绝不抛错、绝不整体作废。
 * 结构（缺省即视为未提供）：
 *   { clarify: { <slot>: <string> }, no_result?: string, choices?: string, confirmation?: string }
 */
export function parsePhraseCandidates(raw: unknown, locale: AppLocale): PhraseCandidates {
  const result = emptyPhrases();
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return result;
  const objective = raw as Record<string, unknown>;

  const clarify = objective.clarify;
  if (clarify !== null && typeof clarify === 'object' && !Array.isArray(clarify)) {
    for (const [slot, value] of Object.entries(clarify as Record<string, unknown>)) {
      const validation = validatePhraseText('clarify', locale, value);
      if (validation.ok) result.clarify[slot] = validation.text;
    }
  }

  for (const kind of ['no_result', 'choices', 'confirmation', 'social', 'guidance'] as const) {
    const validation = validatePhraseText(kind, locale, objective[kind]);
    if (validation.ok) result[kind] = validation.text;
  }
  return result;
}

export type PhraseValues = Record<string, string | number | boolean | null | undefined>;

/** 注入白名单占位符，得到最终话术；候选为空返回 null（调用方回退 i18n 模板）。 */
export function renderPhrase(
  kind: PhraseKind,
  candidate: string | null | undefined,
  values: PhraseValues = {},
): string | null {
  if (typeof candidate !== 'string' || candidate.trim().length === 0) return null;
  let rendered = candidate;
  for (const name of PHRASE_PLACEHOLDERS[kind]) {
    const value = values[name];
    rendered = rendered
      .split('{' + name + '}')
      .join(value === undefined || value === null ? '' : String(value));
  }
  const trimmed = rendered.trim();
  return trimmed.length > 0 ? trimmed : null;
}
