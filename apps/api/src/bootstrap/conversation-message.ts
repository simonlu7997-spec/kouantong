/**
 * @ktt/api / bootstrap / conversation-message —— 领域编排结果 → §7.3 消息响应形状的**唯一**映射。
 *
 * 传输层（apps/api/src/routes/conversations.ts）与实时语音网关接线（apps/api/src/bootstrap/communication.ts）
 * 共用本函数，确保 HTTP /messages 与 §7.9 assistant.text 的结构化字段来自同一份 §7.3 Schema 与语义，
 * 不出现两套映射或 WS 专用定义。
 */
import { z } from 'zod';
import { publicApi } from '@ktt/contracts';
import type { ConversationTurnResult } from '@ktt/domain-conversation';

/** §7.3 POST /conversations/:id/messages 的 data（唯一事实来源）。 */
export type ConversationMessageData = z.infer<typeof publicApi.conversationMessageDataSchema>;

type ChoiceKind = 'hotel' | 'shopping_quote' | 'merchant' | 'ride_request';

function choiceKindOf(kind: string): ChoiceKind {
  if (kind === 'product' || kind === 'shopping_quote') return 'shopping_quote';
  if (kind === 'merchant' || kind === 'merchant_card') return 'merchant';
  // v1.0.20：叫车单不是商家也不是商品；不得落进 hotel 默认分支。
  if (kind === 'ride_request') return 'ride_request';
  return 'hotel';
}

/** §7.3：只有规范化后的商家类候选（hotel / merchant）才投影 location / merchantId。 */
function projectsMerchantFields(kind: ChoiceKind): boolean {
  return kind === 'hotel' || kind === 'merchant';
}

function priceFenOf(payload: Record<string, unknown>): number | null {
  for (const key of ['nightlyPriceFen', 'minPriceFen', 'priceFen', 'totalFen']) {
    const value = payload[key];
    if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.round(value));
  }
  return null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export interface ConversationMessageMapping {
  result: ConversationTurnResult;
  /** 落库后的助手消息 id（§7.3 assistantMessage.messageId）。 */
  messageId: string;
  /** 落库后的助手消息创建时间（§7.3 assistantMessage.createdAt）。 */
  createdAt: Date;
}

/** 领域结果 → §7.3 data：候选最多 3 个（沿用 §7.3 choices max(3)）。 */
export function toConversationMessageData(input: ConversationMessageMapping): ConversationMessageData {
  const { result } = input;
  const choices = result.choices.slice(0, 3).map((choice) => {
    const kind = choiceKindOf(choice.kind);
    // §7.3 地图位置：仅商家类（hotel / merchant）投影既有商家数据（payload 经纬度按 GCJ-02 解释）；
    // 非商家候选（含 shopping_quote）即使 payload 带坐标 / merchantId 也恒为 null。
    const merchantFields = projectsMerchantFields(kind);
    return {
      choiceId: choice.id,
      kind,
      title: choice.title,
      subtitle: choice.subtitle.length > 0 ? choice.subtitle : null,
      priceFen: priceFenOf(choice.payload),
      reason:
        result.choiceReason === 'insufficient_supply'
          ? ('insufficient_supply' as const)
          : result.choiceReason === 'refinement_exhausted'
            ? ('refinement_exhausted' as const)
            : ('normal' as const),
      location: merchantFields
        ? publicApi.resolveMerchantLocation({
            latitude: numberOrNull(choice.payload.latitude),
            longitude: numberOrNull(choice.payload.longitude),
            addressText: textOrNull(choice.payload.addressText),
          })
        : null,
      merchantId: merchantFields ? textOrNull(choice.payload.merchantId) : null,
      // 商品类候选：payload.productId 透出给前端做详情页跳转。
      productId: kind === 'shopping_quote' ? textOrNull(choice.payload.productId) : null,
    };
  });
  return {
    assistantMessage: {
      messageId: input.messageId,
      text: result.message.text,
      locale: result.message.locale,
      createdAt: input.createdAt.toISOString(),
    },
    state: result.state,
    intent: result.intent,
    missingSlots: result.missingSlots,
    choices,
    fallback: result.fallback.mode !== 'none',
    // AI-Native Need：草稿 + 安全 handoff（页面据此预填，写操作仍由页面显式触发）
    need: result.need,
    handoff: result.handoff,
  };
}
