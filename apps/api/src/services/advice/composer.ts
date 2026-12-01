/**
 * @ktt/api / services / advice / composer —— 模型只组织语言（默认关闭，走规则降级）。
 *
 * 与仓库既有 grounded composer 同思路：严格 JSON、只允许引用给定事实与比较、
 * 失败/超时返回 null 由编排层降级。这里用独立端口，避免把详情页语义塞进对话模型协议。
 */
import type { AdviceClaim, AdviceComparison, AdviceFact, AdviceLocale } from './types.ts';

export interface AdviceComposeInput {
  locale: AdviceLocale;
  targetType: 'hotel' | 'merchant' | 'product';
  targetTitle: string;
  facts: readonly AdviceFact[];
  comparisons: readonly AdviceComparison[];
  candidates: ReadonlyArray<{ id: string; title: string }>;
}

export interface AdviceComposeResult {
  text: string;
  claims: AdviceClaim[];
}

export interface AdviceComposerPort {
  readonly model: string;
  compose(input: AdviceComposeInput): Promise<AdviceComposeResult | null>;
}

const LOCALE_NAME: Record<AdviceLocale, string> = {
  'zh-CN': '简体中文',
  'ru-RU': '俄语',
  'kk-KZ': '哈萨克语',
};

export interface HttpAdviceComposerOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

/** DeepSeek Chat Completions 适配：temperature 0.3、json_object、只输出 JSON。 */
export class DeepSeekAdviceComposer implements AdviceComposerPort {
  readonly model: string;
  private readonly options: HttpAdviceComposerOptions;

  constructor(options: HttpAdviceComposerOptions) {
    this.options = options;
    this.model = options.model;
  }

  async compose(input: AdviceComposeInput): Promise<AdviceComposeResult | null> {
    // 允许出现的数字：事实值本身 + 分→元的展示换算；实体名里的数字不在此列。
    const allowedNumbers = new Set<string>();
    for (const fact of input.facts) {
      if (typeof fact.value === 'number' && Number.isFinite(fact.value)) {
        allowedNumbers.add(String(fact.value));
        if (Number.isInteger(fact.value)) allowedNumbers.add(String(fact.value / 100));
        allowedNumbers.add(String(Math.round(fact.value) / 100));
      }
    }
    const numberList = [...allowedNumbers].slice(0, 12).join('、') || '（无）';
    const system = [
      '你是中哈口岸的服务助手「小二哥」，用' + LOCALE_NAME[input.locale] + '写 1–3 句建议。',
      '语言硬约束：整段文案必须使用' + LOCALE_NAME[input.locale] + '；除专有名词外不得出现中文（中文页面除外）。',
      '数字硬约束：宁可只写一句不含数字的定性建议，也不要写事实包里没有的数字；金额一律写成 ¥ 加数字。',
      '硬性规则：只允许使用下面给出的事实与比较；不得编造库存、时效、政策；不得出现 URL、电话、Markdown。',
      '数字必须原样来自事实值（分可换算为元）；允许的数字仅限：' + numberList + '；不得出现其它任何数字。',
      input.targetType === 'product'
        ? '商品场景额外要求：不要写型号、规格、容量、尺寸、功率、包装数量等数字；建议只引用价格与交付时效，最多 2 个数字。'
        : '',
      '输出严格 JSON：{"text":"...","claims":[{"text":"...","factIds":["..."],"comparisonIds":["..."]}]}',
    ]
      .filter((line) => line.length > 0)
      .join('\n');
    const user = JSON.stringify({
      target: input.targetTitle,
      facts: input.facts.map((fact) => ({ id: fact.factId, field: fact.field, value: fact.value, unit: fact.unit ?? null })),
      comparisons: input.comparisons.map((item) => ({ id: item.comparisonId, kind: item.kind, result: item.result })),
      candidates: input.candidates,
    });

    try {
      const response = await fetch(this.options.baseUrl.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + this.options.apiKey },
        body: JSON.stringify({
          model: this.options.model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
      if (!response.ok) return null;
      const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const content = data.choices?.[0]?.message?.content ?? '';
      const parsed = JSON.parse(content) as { text?: unknown; claims?: unknown };
      if (typeof parsed.text !== 'string' || !Array.isArray(parsed.claims)) return null;
      const claims: AdviceClaim[] = [];
      for (const item of parsed.claims.slice(0, 5)) {
        if (item === null || typeof item !== 'object') continue;
        const claim = item as Record<string, unknown>;
        if (typeof claim.text !== 'string') continue;
        const factIds = Array.isArray(claim.factIds) ? claim.factIds.filter((id): id is string => typeof id === 'string') : [];
        const comparisonIds = Array.isArray(claim.comparisonIds)
          ? claim.comparisonIds.filter((id): id is string => typeof id === 'string')
          : [];
        claims.push({ text: claim.text, factIds, comparisonIds });
      }
      return { text: parsed.text, claims };
    } catch {
      return null;
    }
  }
}
