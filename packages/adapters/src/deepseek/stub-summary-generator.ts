/**
 * @ktt/adapters / deepseek / stub-summary-generator —— 本地确定性摘要生成（测试/本地开发/缺 Key 兜底）。
 *
 * 契约与真实实现一致：产出 text / structured / intentTags / model_name / prompt_tokens / completion_tokens。
 * 完全不联网；intentTags 由消息文本的关键词规则确定性推导，供「按意图最多 2 条检索」的集成测试使用。
 * 硬边界：只产出背景摘要与意图标签，绝不填充价格、库存、订单状态、联系方式等业务事实。
 */
import type { MemorySummaryGenerationInput, MemorySummaryGeneratorPort } from '@ktt/domain-conversation';

export interface StubSummaryCall {
  conversationId: string;
  messageIds: string[];
}

/** 关键词 → 意图（三语；确定性、非模型生成）。 */
const INTENT_KEYWORDS: ReadonlyArray<{ intent: string; keywords: readonly string[] }> = [
  { intent: 'find_hotel', keywords: ['宾馆', '酒店', '住宿', '旅馆', '客房', 'отель', 'гостиниц', 'қонақүй'] },
  { intent: 'find_food', keywords: ['餐厅', '吃饭', '美食', '饭店', 'ресторан', 'кафе', 'мейрамхана'] },
  { intent: 'find_leisure', keywords: ['休闲', '娱乐', '按摩', 'развлеч', 'ойын'] },
  { intent: 'find_shopping', keywords: ['代搜', '购买', '商品', '采购', 'купить', 'тауар'] },
  { intent: 'find_transport', keywords: ['路线', '包车', '车票', 'маршрут', 'жол'] },
];

export function deriveIntentTags(messages: ReadonlyArray<{ text: string }>): string[] {
  const text = messages.map((message) => message.text).join('\n').toLowerCase();
  const tags: string[] = [];
  for (const entry of INTENT_KEYWORDS) {
    if (entry.keywords.some((keyword) => text.includes(keyword.toLowerCase()))) tags.push(entry.intent);
  }
  return tags;
}

export class StubDeepSeekSummaryGenerator implements MemorySummaryGeneratorPort {
  readonly model = 'stub-summary';
  readonly calls: StubSummaryCall[] = [];

  async summarize(input: MemorySummaryGenerationInput): Promise<{
    text: string;
    structured: Record<string, unknown>;
    intentTags: string[];
    modelName: string | null;
    promptTokens: number | null;
    completionTokens: number | null;
  }> {
    this.calls.push({
      conversationId: input.conversationId,
      messageIds: input.messages.map((message) => message.id),
    });
    const transcript = input.messages
      .map((message) => message.role + ': ' + message.text.trim())
      .join(' | ');
    const clipped = transcript.length > 500 ? transcript.slice(0, 500) : transcript;
    const text = '[summary:' + input.locale + '] ' + clipped;
    const intentTags = deriveIntentTags(input.messages);
    return {
      text,
      structured: {
        sourceMessageIds: input.messages.map((message) => message.id),
        previousSummary: input.previousText,
      },
      intentTags,
      modelName: this.model,
      promptTokens: Math.ceil(transcript.length / 4),
      completionTokens: Math.ceil(text.length / 4),
    };
  }
}
