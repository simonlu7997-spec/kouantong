/**
 * @ktt/adapters / deepseek / composer-protocol —— Grounded Composer 请求构造与解析。
 *
 * 约束（智能层 v1 §6.3）：
 *  - temperature 0.3、response_format=json_object；
 *  - 只允许引用给定 evidence / comparison ID；
 *  - 最多 3 句、360 字符；禁 Markdown/URL/联系方式/新候选。
 */
import type { GroundedComparison, GroundedComposeResult, GroundedFact, SupportedLocale } from '@ktt/domain-conversation';

export const COMPOSER_PROMPT_VERSION = 'composer-v1';

const LOCALE_LABEL: Record<SupportedLocale, string> = {
  'zh-CN': '简体中文',
  'ru-RU': '俄语',
  'kk-KZ': '哈萨克语（西里尔字母）',
};

const SYSTEM_PROMPT = [
  '你是口岸生活服务助手的表达层。',
  '只能使用输入中提供的 evidence 与 comparison，禁止生成任何新事实。',
  '禁止出现：价格/库存/距离/评分的自行计算值、商家或商品名（除非来自 candidates 的 title）、',
  '电话、邮箱、链接、Markdown、URL。',
  '输出必须是 JSON：{"locale":string,"sentences":string[],"claims":[{"text":string,"evidenceFactIds":string[],"comparisonIds":string[]}]}',
  'sentences 最多 3 句、总长度不超过 360 字符。每个 claim 至少要引用一个 evidenceFactId。',
  '数字只能来自被引用证据（分可换算为元）。绝对化措辞（最便宜/最近）必须引用对应 comparisonId。',
].join('\n');

export interface ComposerRequestInput {
  model: string;
  locale: SupportedLocale;
  userRequest?: string;
  facts: readonly GroundedFact[];
  comparisons: readonly GroundedComparison[];
  candidateTitles: readonly string[];
}

export function buildComposerChatRequest(input: ComposerRequestInput): Record<string, unknown> {
  const payload = {
    locale: input.locale,
    localeLabel: LOCALE_LABEL[input.locale],
    userRequest: input.userRequest ?? null,
    candidates: input.candidateTitles,
    facts: input.facts.map((fact) => ({
      factId: fact.factId,
      candidateId: fact.candidateId,
      field: fact.field,
      label: fact.label,
      value: fact.value,
      unit: fact.unit ?? null,
    })),
    comparisons: input.comparisons.map((item) => ({
      comparisonId: item.comparisonId,
      kind: item.kind,
      candidateId: item.candidateId,
      label: item.label,
      value: item.value ?? null,
    })),
  };
  return {
    model: input.model,
    temperature: 0.3,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify(payload) },
    ],
  };
}

export function parseComposerEnvelope(raw: string): GroundedComposeResult | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return null;
    const body = parsed as Record<string, unknown>;
    const sentences = Array.isArray(body.sentences) ? body.sentences.filter((s): s is string => typeof s === 'string') : [];
    const claimsRaw = Array.isArray(body.claims) ? body.claims : [];
    const claims = claimsRaw
      .map((claim) => {
        if (typeof claim !== 'object' || claim === null) return null;
        const item = claim as Record<string, unknown>;
        const text = typeof item.text === 'string' ? item.text : '';
        const evidence = Array.isArray(item.evidenceFactIds)
          ? item.evidenceFactIds.filter((id): id is string => typeof id === 'string')
          : [];
        const comparisons = Array.isArray(item.comparisonIds)
          ? item.comparisonIds.filter((id): id is string => typeof id === 'string')
          : [];
        if (text.length === 0) return null;
        return { text, evidenceFactIds: evidence, comparisonIds: comparisons };
      })
      .filter((claim): claim is NonNullable<typeof claim> => claim !== null);
    const locale = typeof body.locale === 'string' ? body.locale : 'zh-CN';
    if (sentences.length === 0 && claims.length === 0) return null;
    return { locale, sentences, claims };
  } catch {
    return null;
  }
}
