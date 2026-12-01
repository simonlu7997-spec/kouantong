/**
 * @ktt/domain-analytics / domain / event-names —— 埋点事件名与核心漏斗口径（ARCH_SPEC §10 / Task 23）。
 *
 * 客户端埋点与看板共用同一常量，避免口径漂移；未登记的事件名仍可上报（不阻断业务），
 * 但核心漏斗只统计下列受控事件名。
 */
export const ANALYTICS_EVENT_NAMES = [
  'session_started',
  'conversation_started',
  'intent_identified',
  'candidates_presented',
  'choice_selected',
  'order_created',
  'payment_succeeded',
  'merchant_result_viewed',
  'lead_created',
  'dispatch_accepted',
  // AI-Native Need 编排（Phase 3）：只带 id / kind / 计数，禁止 PII
  'need_created',
  'need_kind_corrected',
  'need_slot_corrected',
  'need_confirmed',
  'need_handed_off',
  'handoff_opened',
  'business_action_started',
  'business_action_uncertain',
  'business_action_resolved',
  'need_expired',
  'preview_empty',
  // 智能层 v1 §7.6 影子决策：只含结构字段，不含原文/PII
  'xiaoer_shadow_decision',
] as const;
export type AnalyticsEventName = (typeof ANALYTICS_EVENT_NAMES)[number];

/** 核心漏斗：对话 → 候选 → 下单 → 支付（§10 成功判定口径）。 */
export const CORE_FUNNEL = [
  { step: 'conversation', eventName: 'conversation_started', labelZh: '进入对话' },
  { step: 'candidates', eventName: 'candidates_presented', labelZh: '查看候选' },
  { step: 'order', eventName: 'order_created', labelZh: '下单' },
  { step: 'payment', eventName: 'payment_succeeded', labelZh: '支付' },
] as const;
export type FunnelStepKey = (typeof CORE_FUNNEL)[number]['step'];
export const FUNNEL_STEP_KEYS: readonly FunnelStepKey[] = CORE_FUNNEL.map((entry) => entry.step);

/** 单批上限（§7.3）。 */
export const BATCH_MAX_EVENTS = 50;
export const EVENT_NAME_MAX_LENGTH = 100;
/** properties 序列化上限（隐私：限制明细体积，拒绝超大 payload）。 */
export const PROPERTIES_MAX_BYTES = 4096;
/** 埋点明细保留天数（§2.4）。 */
export const RETENTION_DAYS = 365;
