/**
 * @ktt/domain-conversation / domain / intents —— 意图白名单与编排阈值（ARCH_SPEC §4.4）。
 *
 * 白名单是唯一事实来源：模型输出、规则降级、工具白名单都以此为准；
 * 白名单外的意图一律拒绝（KTT_2201），不得进入工具执行。
 */

import type { DecisionCode, TurnAct } from './turn-decision.ts';

export const INTENT_WHITELIST = [
  'find_hotel',
  'book_hotel',
  'find_food',
  'find_leisure',
  'search_product',
  'track_order',
  'call_merchant',
  'navigate_merchant',
  'translate_short_text',
  'human_help',
  // ── Task 33（ARCH_SPEC v1.0.16 §4.4）：非业务意图白名单扩展 ──
  // 问候/致谢/闲聊 = social；能力询问 = capability_help；业务外话题 = unsupported_topic；
  // 对已展示候选的「便宜点/近一点/换一家」= refine_choices（只在候选快照内确定性重筛）。
  'social',
  'capability_help',
  'unsupported_topic',
  'refine_choices',
  // ── v1.0.20：出行信息撮合（不派单、不报价、不经手车费）──
  'request_ride',
  'cancel_ride',
  'ride_status',
] as const;

/** 不执行业务工具、也不需要澄清槽位的非业务意图（§10.4.2）。 */
export const NON_BUSINESS_INTENTS: readonly Intent[] = [
  'social',
  'capability_help',
  'unsupported_topic',
] as const;

export type Intent = (typeof INTENT_WHITELIST)[number];

export function isWhitelistedIntent(value: unknown): value is Intent {
  return typeof value === 'string' && (INTENT_WHITELIST as readonly string[]).includes(value);
}

/**
 * 置信度阈值（Task 33 语义，ARCH_SPEC v1.0.16 §4.4）：
 * 允许执行业务工具或确认一个专用非业务意图，**不再是首轮转人工阈值**。
 * 低于阈值一律走 guidance（具体问句 + 支持范围 + 既有快捷方式）。
 */
export const CLASSIFY_CONFIDENCE_THRESHOLD = 0.72;
/**
 * 连续实际输出的澄清轮数上限（§4.4 / §8 / §10.4.2）。
 * 2026-11-24：2 → 3。司机/旅客常在第三句才说清关键条件（车长、座位、日期），
 * 两轮就放弃会让对话显得"问两句就不管了"。仍保留硬上限，避免无限追问。
 */
export const MAX_CLARIFICATION_TURNS = 3;
/** 兼容既有调用方的别名；语义同 MAX_CLARIFICATION_TURNS。 */
export const MAX_CLARIFICATIONS = MAX_CLARIFICATION_TURNS;

/** 候选重筛的受控操作（模型只能在这个枚举内选择）。 */
export type RefinementOperation = 'filter' | 'rerank' | 'exclude_shown';

/**
 * refine_choices 的受控输出：模型只能给「方向 + 要排除的候选 id」，
 * 具体价格/距离排序与结果裁剪由领域确定性完成（§4.4 refinement 契约）。
 */
export interface RefinementInstruction {
  operation: RefinementOperation;
  priceDirection: 'lower' | null;
  distanceDirection: 'nearer' | null;
  excludeChoiceIds: string[];
}

/** 三语「支持范围」冻结枚举（guidance 的 {supportedScopes} 取值，模型不得编写）。 */
export const SUPPORTED_SCOPES: Record<'zh-CN' | 'ru-RU' | 'kk-KZ', string> = {
  'zh-CN': '住宿查询与预订、餐饮与休闲推荐、商品代搜、订单进度、商家联系与导航、短句翻译',
  'ru-RU':
    'поиск и бронирование жилья, рестораны и досуг, поиск товаров, статус заказа, связь с продавцом и навигация, перевод фраз',
  'kk-KZ':
    'тұрғын үй іздеу және брондау, мейрамхана мен демалыс, тауар іздеу, тапсырыс күйі, сатушымен байланыс және навигация, сөйлем аудару',
};
/** 3 选 1：候选上限（§10.4：不超过 3 个真实候选）。 */
export const MAX_CHOICES = 3;

/** 允许写操作（确定性工具）的意图；其余意图只能走只读工具。 */
/**
 * 可写意图：只有这些意图在用户点选候选后会执行白名单写工具。
 *
 * v1.0.21（2026-11-06）：移除 search_product —— 对话不再创建代搜需求单。
 * 原因：对话里看不到预算/规格/数量的完整确认，容易「说一句就开单」；
 * 现在改为在小二哥里识别需求 → 跳代搜页预填描述 → 用户在那里显式提交。
 */
/**
 * 对话层可写意图：**空集**。
 *
 * 2026-11-06（小二哥智能层 v1 · Phase 0 §5.1 边界审计）：
 * 审计发现 `book_hotel` 在 `awaiting_choice` + 用户点选住宿候选时，会经
 * `resolveChoice → executeWrite → hotel.order.create` 真的创建住宿订单/hold，
 * 与「对话不得创建订单/hold」的红线冲突。已移除该能力。
 *
 * 现在所有业务写操作（下单、hold、支付、叫车广播）只能由业务页面显式触发。
 * 保留空数组而非删除常量，是为了让 `WriteEligibleIntent = never` 在编译期
 * 继续封死任何写工具注册。
 */
export const WRITE_CAPABLE_INTENTS = [] as const satisfies readonly Intent[];

/**
 * 写工具只能声明这些意图（编译期收口）。
 * 任何写工具若声明 search_product / request_ride 等，会在类型检查阶段失败，
 * 不再只依赖运行期白名单。
 */
export type WriteEligibleIntent = (typeof WRITE_CAPABLE_INTENTS)[number];

const WRITE_ELIGIBLE_SET: ReadonlySet<Intent> = new Set<Intent>(WRITE_CAPABLE_INTENTS);

/** 运行期判断该意图是否允许写工具；与编译期类型 WriteEligibleIntent 同源。 */
export function isWriteEligibleIntent(intent: Intent): intent is WriteEligibleIntent {
  return WRITE_ELIGIBLE_SET.has(intent);
}

export type SafetyLevel = 'ok' | 'unsupported' | 'sensitive';

/** 规范化后的意图结果（模型输出必须通过严格 Schema 校验后才会变成该形状）。 */
/** §7.4 建议值来源白名单：只允许这三类，模型不得自造理由。 */
export type SlotProposalBasis = 'product_default' | 'current_time' | 'explicit_memory';

/** 建议值：可减少输入负担，但必须显式确认，不得伪装成用户事实。 */
export interface SlotProposal {
  slot: string;
  value: string | number | boolean;
  basis: SlotProposalBasis;
  requiresConfirmation: true;
}

export interface IntentResult {
  intent: Intent;
  confidence: number;
  slots: Record<string, string | number | boolean | null>;
  missingRequiredSlots: string[];
  safety: SafetyLevel;
  /** refine_choices 的受控重筛参数；其他意图为 null。 */
  refinement?: RefinementInstruction | null;
  /**
   * 智能层 v1 §7：可选的下一步动作（模型从固定集合中选择）。
   * 缺省时由编排层按 missingSlots/choices 确定性推导；非法值在解析阶段丢弃。
   */
  act?: TurnAct;
  /** §7.4：可选建议值；逐条校验，非法项丢弃，不影响意图/槽位结果。 */
  proposals?: SlotProposal[];
  /** §7.1：模型选择的决策码；非法值丢弃，由编排层按 act 确定性推导。 */
  decisionCode?: DecisionCode;
}
