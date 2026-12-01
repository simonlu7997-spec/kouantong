/**
 * @ktt/domain-conversation / domain / confirmation —— 代搜「对话内确认」结构化文案（ARCH_SPEC §7.3 / 方案 B）。
 *
 * §7 会话响应契约没有「结构化确认」字段：确认信息只写入 assistantMessage.text（多行带标签的本地化文本），
 * 分层（P3-4）：领域层只产出结构化数据与解析；三语（zh-CN / ru-RU / kk-KZ）文案渲染在应用层
 * application/confirmation-text.ts 完成（领域层不依赖 @ktt/i18n）。结构化副本仅存 conversation_messages.structured_content。
 */
/** 运营联系客户的默认时效（分钟）；可经 ConversationServiceDeps.contactWindowMinutes 覆盖。 */
export const DEFAULT_OPERATOR_CONTACT_WINDOW_MINUTES = 120;

export const SHOPPING_CONFIRMATION_KIND = 'shopping_request_confirmation' as const;

export interface ShoppingConfirmationInput {
  requestId: string;
  requestNo: string;
  status: string;
  item: string | null;
  specification: string | null;
  budgetMaxFen: number | null;
  quantity: number | null;
  priceMinFen: number | null;
  priceMaxFen: number | null;
  contactWindowMinutes: number;
  reused: boolean;
}

export interface RenderedShoppingConfirmation {
  text: string;
  structured: Record<string, unknown>;
}

function asText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function asFen(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

function asCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

/** 从写工具返回的候选 payload 解析确认数据；kind 不符或缺少必需字段时返回 null。 */
export function shoppingConfirmationFromPayload(
  payload: Record<string, unknown>,
): ShoppingConfirmationInput | null {
  if (payload.kind !== SHOPPING_CONFIRMATION_KIND) return null;
  const requestId = asText(payload.requestId);
  const requestNo = asText(payload.requestNo);
  if (!requestId || !requestNo) return null;
  return {
    requestId,
    requestNo,
    status: asText(payload.status) ?? 'searching',
    item: asText(payload.item),
    specification: asText(payload.specification),
    budgetMaxFen: asFen(payload.budgetMaxFen),
    quantity: asCount(payload.quantity),
    priceMinFen: asFen(payload.priceMinFen),
    priceMaxFen: asFen(payload.priceMaxFen),
    contactWindowMinutes:
      asCount(payload.contactWindowMinutes) ?? DEFAULT_OPERATOR_CONTACT_WINDOW_MINUTES,
    reused: payload.reused === true,
  };
}
