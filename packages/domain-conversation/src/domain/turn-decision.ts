/**
 * @ktt/domain-conversation / domain / turn-decision —— 有限策略（智能层 v1 §7）。
 *
 * 模型只能在固定动作集合中选择，不能输出工具名、自由执行计划或循环。
 * 第一版不落库：DialogueState 由会话消息与槽位纯函数推导（无 migration）。
 */
import type { Intent } from './intents.ts';
import { INTENT_WHITELIST, WRITE_CAPABLE_INTENTS } from './intents.ts';
import { knownSlots, missingRequiredSlots, REQUIRED_SLOTS } from './slots.ts';
import { isAffirmative, isNegative, isSkipUtterance } from './slot-policy.ts';

export const TURN_ACTS = ['clarify', 'search', 'compare', 'refine', 'confirm', 'handoff', 'recover', 'refuse'] as const;
export type TurnAct = (typeof TURN_ACTS)[number];

/**
 * §7.1：决策码是**代码冻结枚举**。模型只能从集合里选，不得输出自由文本 reason。
 * 比任务书示例多一个 MISSING_REQUIRED_SLOT（query / orderNo / merchantRef 等通用缺失）。
 */
export const DECISION_CODES = [
  'READY_TO_SEARCH',
  'MISSING_REQUIRED_ORIGIN',
  'MISSING_REQUIRED_DESTINATION',
  'MISSING_REQUIRED_STAY_DATE',
  'MISSING_REQUIRED_SLOT',
  'LOW_CONFIDENCE_DOMAIN',
  'CONFLICTING_SLOT_VALUE',
  'REFINE_EXISTING_CANDIDATES',
  'READY_FOR_HANDOFF',
  'UNSUPPORTED_CAPABILITY',
  'SENSITIVE_INPUT',
] as const;
export type DecisionCode = (typeof DECISION_CODES)[number];

/** act 与决策码必须语义一致：防止「clarify 配 READY_TO_SEARCH」这种自相矛盾的决策。 */
const CODES_BY_ACT: Record<TurnAct, readonly DecisionCode[]> = {
  clarify: [
    'MISSING_REQUIRED_ORIGIN',
    'MISSING_REQUIRED_DESTINATION',
    'MISSING_REQUIRED_STAY_DATE',
    'MISSING_REQUIRED_SLOT',
    'LOW_CONFIDENCE_DOMAIN',
    'CONFLICTING_SLOT_VALUE',
  ],
  search: ['READY_TO_SEARCH'],
  compare: ['READY_TO_SEARCH'],
  refine: ['REFINE_EXISTING_CANDIDATES'],
  confirm: ['READY_TO_SEARCH', 'READY_FOR_HANDOFF'],
  handoff: ['READY_FOR_HANDOFF'],
  recover: ['LOW_CONFIDENCE_DOMAIN', 'CONFLICTING_SLOT_VALUE', 'READY_FOR_HANDOFF'],
  refuse: ['UNSUPPORTED_CAPABILITY', 'SENSITIVE_INPUT'],
};

/**
 * 模型未给决策码时的确定性推导：必须按 **act** 解释缺失，
 * 否则「search + 槽位不全」会先被判成 act/决策码矛盾，掩盖真正的槽位问题。
 */
export function deriveDecisionCode(input: {
  intent: Intent;
  act: TurnAct;
  missing: readonly string[];
  confidence: number;
}): DecisionCode {
  switch (input.act) {
    case 'clarify':
      if (input.missing.length > 0) return decisionCodeForMissing(input.intent, input.missing);
      return input.confidence < LOW_CONFIDENCE ? 'LOW_CONFIDENCE_DOMAIN' : 'MISSING_REQUIRED_SLOT';
    case 'search':
    case 'compare':
    case 'confirm':
      return 'READY_TO_SEARCH';
    case 'refine':
      return 'REFINE_EXISTING_CANDIDATES';
    case 'handoff':
      return 'READY_FOR_HANDOFF';
    case 'refuse':
      return 'UNSUPPORTED_CAPABILITY';
    case 'recover':
      return 'LOW_CONFIDENCE_DOMAIN';
  }
}

function deriveDecisionCodeFor(decision: TurnDecision, missing: readonly string[]): DecisionCode {
  return deriveDecisionCode({
    intent: decision.intent,
    act: decision.act,
    missing,
    confidence: decision.confidence,
  });
}

/** 影子模式的脱敏记录：只含决策结构，不含原始文本、槽位值、手机号或坐标。 */
export interface ShadowDecisionRecord {
  conversationId: string;
  locale: string;
  intent: Intent;
  act: TurnAct;
  decisionCode: DecisionCode;
  confidence: number;
  missingCount: number;
  /** 本会话内的第几轮（含当前轮），用于算 successful-turns-to-task。 */
  turnIndex: number;
  /** 本轮是否到达决策点（有候选可看 / 可交接），用于算任务达成率。 */
  taskCompleted: boolean;
  /** 用户本轮是否改写了已有槽位（关键槽位修正率）。 */
  slotCorrected: boolean;
  /** 本轮是否在重复追问已经问过的槽位（重复澄清率）。 */
  repeatedClarification: boolean;
  /** 本轮是否发出了 handoff（错误 handoff 率的分母）。 */
  handoffIssued: boolean;
  /** act 来自模型选择还是确定性推导。 */
  actSource: 'model' | 'derived';
  /** 决策码来自模型选择还是确定性推导。 */
  codeSource: 'model' | 'derived';
  /** 模型决策码与确定性推导是否一致（仅当模型给了码时有意义）。 */
  codeMatchedDerived?: boolean;
}

/**
 * §7.2 槽位冲突检测：同一槽位在相邻轮被改成不同值，且用户**没有**明确纠正措辞时，
 * 视为「隐式冲突」——需要确认到底用哪个值，而不是静默覆盖。
 *
 * 有明确纠正词（改/不对/重新…）时不算冲突：那是正常的修改意图。
 */
const CONFLICT_WATCH_SLOTS = new Set([
  'checkIn',
  'checkOut',
  'guestCount',
  'roomCount',
  'passengerCount',
  'quantity',
  'origin',
  'destination',
]);

const CORRECTION_PATTERN =
  /(改成|改到|改为|改一下|不是|不对|不，|重新|换成|换到|纠正|说错)|(помен|исправ|не так|неверно)|(өзгерт|қате|дұрыс емес)/i;

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && String(value).length > 0;
}

export function detectSlotConflicts(input: {
  previous: Record<string, unknown>;
  incoming: Record<string, unknown>;
  text: string;
}): string[] {
  if (CORRECTION_PATTERN.test(input.text)) return [];
  const conflicts: string[] = [];
  for (const slot of CONFLICT_WATCH_SLOTS) {
    const previousValue = input.previous[slot];
    const incomingValue = input.incoming[slot];
    if (hasValue(previousValue) && hasValue(incomingValue) && String(previousValue) !== String(incomingValue)) {
      conflicts.push(slot);
    }
  }
  return conflicts;
}

export interface PendingConflict {
  slot: string;
  previousValue: unknown;
  newValue: unknown;
}

/**
 * 找出「上一轮助手问了冲突确认、这一轮用户正在回答」的待确认冲突。
 * 当前用户消息已落库，因此从末尾跳过 user 消息，取最近一条 assistant。
 */
export function resolvePendingConflict(messages: readonly HistoryMessage[]): PendingConflict | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    if (message.role === 'user') continue;
    if (message.role !== 'assistant') continue;
    const structured = message.structured ?? {};
    if (structured.kind === 'conflict_confirm' && typeof structured.askedSlot === 'string') {
      return {
        slot: structured.askedSlot,
        previousValue: structured.previousValue,
        newValue: structured.newValue,
      };
    }
    return null;
  }
  return null;
}

/** 决策码是否允许与该 act 搭配（§7.1 语义一致性）。 */
export function isDecisionCodeAllowedForAct(act: TurnAct, code: string): code is DecisionCode {
  return (CODES_BY_ACT[act] ?? []).includes(code as DecisionCode);
}

/** 缺失槽位 → 决策码；用于确定性推导（模型未给时）。 */
export function decisionCodeForMissing(intent: Intent, missing: readonly string[]): DecisionCode {
  if (missing.length === 0) return 'READY_TO_SEARCH';
  if (missing.includes('origin')) return 'MISSING_REQUIRED_ORIGIN';
  if (missing.includes('destination')) return 'MISSING_REQUIRED_DESTINATION';
  if (intent === 'find_hotel' || intent === 'book_hotel') {
    if (missing.includes('checkIn') || missing.includes('checkOut')) return 'MISSING_REQUIRED_STAY_DATE';
  }
  return 'MISSING_REQUIRED_SLOT';
}

export interface TurnDecision {
  act: TurnAct;
  intent: Intent;
  confidence: number;
  slots: Record<string, unknown>;
  /** 模型自报的缺失槽位；校验时以 slots 实算为准，此处仅作协议对齐。 */
  missingRequiredSlots?: string[];
  /**
   * 建议值：必须显式确认（requiresConfirmation 恒为 true），
   * 不得静默写入已确认 Need，也不得用于业务写操作。
   */
  proposedSlots?: Record<string, { value: unknown; requiresConfirmation: true; source: 'model_suggestion' }>;
  /** §7.1：代码冻结枚举；缺省时由 decisionCodeForMissing 确定性推导。 */
  decisionCode?: DecisionCode;
}

export type DecisionValidationCode =
  | 'ok'
  | 'intent_not_whitelisted'
  | 'act_not_allowed'
  | 'write_intent_forbidden'
  | 'tool_name_forbidden'
  | 'low_confidence_requires_clarify'
  | 'proposed_slot_not_allowed'
  | 'proposal_requires_confirmation'
  | 'decision_code_not_allowed'
  | 'decision_code_act_mismatch'
  | 'clarify_without_missing_or_conflict'
  | 'search_slots_incomplete'
  | 'handoff_requires_complete_slots';

const ACT_BY_INTENT: Partial<Record<Intent, readonly TurnAct[]>> = {
  find_hotel: ['search', 'compare', 'refine', 'clarify', 'handoff', 'recover'],
  book_hotel: ['search', 'confirm', 'clarify', 'handoff', 'recover'],
  find_food: ['search', 'compare', 'refine', 'clarify', 'handoff', 'recover'],
  find_leisure: ['search', 'compare', 'refine', 'clarify', 'handoff', 'recover'],
  search_product: ['search', 'compare', 'refine', 'clarify', 'handoff', 'recover'],
  request_ride: ['search', 'clarify', 'handoff', 'recover'],
  ride_status: ['confirm', 'recover'],
  cancel_ride: ['confirm', 'recover'],
  track_order: ['confirm', 'recover'],
  call_merchant: ['confirm', 'handoff', 'recover'],
  navigate_merchant: ['confirm', 'handoff', 'recover'],
  translate_short_text: ['confirm', 'recover'],
  refine_choices: ['refine', 'compare'],
  social: ['refuse'],
  capability_help: ['refuse'],
  unsupported_topic: ['refuse'],
  human_help: ['handoff', 'refuse'],
};

const LOW_CONFIDENCE = 0.55;

/** act 是否属于该意图允许的集合（用于校验模型自带 act；非法值必须回落推导）。 */
export function isActAllowedForIntent(intent: Intent, act: TurnAct): boolean {
  return (ACT_BY_INTENT[intent] ?? []).includes(act);
}

export function validateTurnDecision(decision: TurnDecision): { ok: true } | { ok: false; code: DecisionValidationCode; details: Record<string, unknown> } {
  if (!INTENT_WHITELIST.includes(decision.intent)) {
    return { ok: false, code: 'intent_not_whitelisted', details: { intent: decision.intent } };
  }
  if ((WRITE_CAPABLE_INTENTS as readonly Intent[]).includes(decision.intent)) {
    // 当前 WRITE_CAPABLE_INTENTS 为空集；保留判断，防止未来重新接通对话写能力。
    return { ok: false, code: 'write_intent_forbidden', details: { intent: decision.intent } };
  }
  const allowed = ACT_BY_INTENT[decision.intent] ?? [];
  if (!allowed.includes(decision.act)) {
    return { ok: false, code: 'act_not_allowed', details: { intent: decision.intent, act: decision.act, allowed } };
  }
  if (JSON.stringify(decision).match(/"(toolName|tools|plan|steps)"/)) {
    return { ok: false, code: 'tool_name_forbidden', details: {} };
  }
  // §7.4 建议值白名单：只允许该意图已知槽位，且必须显式要求确认。
  const allowedSlots = new Set(knownSlots(decision.intent));
  for (const [slot, proposal] of Object.entries(decision.proposedSlots ?? {})) {
    if (!allowedSlots.has(slot)) {
      return { ok: false, code: 'proposed_slot_not_allowed', details: { slot } };
    }
    if (proposal.requiresConfirmation !== true) {
      return { ok: false, code: 'proposal_requires_confirmation', details: { slot } };
    }
  }
  // 以 slots 实算的缺失为准，不信任模型自报的 missingRequiredSlots。
  const missing = missingRequiredSlots(decision.intent, decision.slots);
  // §7.1：决策码必须是冻结枚举，且与 act 语义一致（模型未给时按 act + 缺失确定性推导）。
  const computedCode: string = decision.decisionCode ?? deriveDecisionCodeFor(decision, missing);
  if (!(DECISION_CODES as readonly string[]).includes(computedCode)) {
    return { ok: false, code: 'decision_code_not_allowed', details: { decisionCode: computedCode } };
  }
  const codesForAct = CODES_BY_ACT[decision.act] ?? [];
  if (!codesForAct.includes(computedCode as DecisionCode)) {
    return {
      ok: false,
      code: 'decision_code_act_mismatch',
      details: { act: decision.act, decisionCode: computedCode, allowed: codesForAct },
    };
  }
  // §7.2：clarify 必须对应真实缺失、冲突或低置信，不能无理由追问。
  if (decision.act === 'clarify') {
    const justified =
      missing.length > 0 || decision.confidence < LOW_CONFIDENCE || computedCode === 'CONFLICTING_SLOT_VALUE';
    if (!justified) {
      return { ok: false, code: 'clarify_without_missing_or_conflict', details: { confidence: decision.confidence } };
    }
  }
  // §7.2：检索/确认类动作要求槽位齐全，否则必须先澄清。
  if (
    decision.act === 'search' ||
    decision.act === 'compare' ||
    decision.act === 'refine' ||
    decision.act === 'confirm'
  ) {
    if (missing.length > 0) {
      return { ok: false, code: 'search_slots_incomplete', details: { missing } };
    }
  }
  // §7.2：handoff 必须满足 Need 最低要求（必填齐全 + 置信度够）。
  if (decision.act === 'handoff' && missing.length > 0) {
    return { ok: false, code: 'handoff_requires_complete_slots', details: { missing } };
  }
  if (decision.confidence < LOW_CONFIDENCE && decision.act !== 'clarify' && decision.act !== 'refuse') {
    return { ok: false, code: 'low_confidence_requires_clarify', details: { confidence: decision.confidence, act: decision.act } };
  }
  return { ok: true };
}

export interface DialogueState {
  /** 已追问过的槽位（避免重复问同一件事）。 */
  askedSlots: string[];
  /** 每个槽位被追问过几次（§7.5：askedCount >= 1 且仍缺失时不再原样追问）。 */
  askedCounts: Record<string, number>;
  /** 用户明确说过「不知道 / 随便」的槽位：必填字段不再重复问，转页面 handoff。 */
  skippedSlots: string[];
  /** 用户拒绝过的建议值：本次会话不再重复建议同一个值。 */
  rejectedProposals: Record<string, unknown>;
  /** 槽位来源：当前表达 > L0 > L1/L2；用于「不重复问已知信息」。 */
  slotSources: Record<string, 'user' | 'memory' | 'page' | 'default'>;
  /** 是否已进入确认态。 */
  confirmed: boolean;
  lastAct?: TurnAct;
}

/** 待确认的建议值：由携带 proposal 的澄清消息 + 随后一条用户回复推导。 */
export interface PendingProposal {
  slot: string;
  value: unknown;
  /** 用户是否已明确接受（服务层据此把建议值写入槽位）。 */
  accepted: boolean;
  /** 用户是否已明确拒绝。 */
  rejected: boolean;
}

interface HistoryMessage {
  role: string;
  text: string;
  structured?: Record<string, unknown>;
}

/** 纯函数推导对话状态（不落库）；缺失/异常时退化为空状态。 */
export function deriveDialogueState(input: { messages: readonly HistoryMessage[]; slots: Record<string, unknown> }): DialogueState {
  const asked = new Set<string>();
  const askedCounts: Record<string, number> = {};
  const skipped = new Set<string>();
  const rejectedProposals: Record<string, unknown> = {};
  let lastAct: TurnAct | undefined;
  let confirmed = false;
  // 上一轮追问的槽位与（可选）建议值，用于解读本轮用户回复。
  let pending: { slot: string; hasProposal: boolean; value: unknown } | null = null;
  for (const message of input.messages) {
    const structured = message.structured ?? {};
    if (message.role === 'assistant') {
      // 只记录「实际追问过的那一个槽位」，不能把整份 missingSlots 当作已问，
      // 否则第二轮会把所有缺失槽位都当成问过，直接掉到 recover。
      // 合并提问会一次记录多个槽位（§7.5），两种形状都要认。
      const askedList = Array.isArray(structured.askedSlots)
        ? structured.askedSlots.filter((value): value is string => typeof value === 'string')
        : typeof structured.askedSlot === 'string'
          ? [structured.askedSlot]
          : [];
      for (const askedOne of askedList) {
        if (askedOne.length === 0) continue;
        asked.add(askedOne);
        askedCounts[askedOne] = (askedCounts[askedOne] ?? 0) + 1;
      }
      if (typeof structured.askedSlot === 'string' && structured.askedSlot.length > 0) {
        pending = {
          slot: structured.askedSlot,
          hasProposal: structured.proposalValue !== undefined && structured.proposalValue !== null,
          value: structured.proposalValue,
        };
      }
      if (typeof structured.act === 'string' && (TURN_ACTS as readonly string[]).includes(structured.act)) {
        lastAct = structured.act as TurnAct;
      }
      if (structured.kind === 'selection_confirmed') confirmed = true;
      continue;
    }
    if (message.role === 'user' && pending) {
      // §7.5：用户说「不知道/随便」→ 该槽位标记跳过，不再原样追问。
      if (isSkipUtterance(message.text)) skipped.add(pending.slot);
      // §7.4：用户拒绝建议值 → 记录，本次会话不再建议同一个值。
      if (pending.hasProposal && isNegative(message.text)) rejectedProposals[pending.slot] = pending.value;
      pending = null;
    }
  }
  const slotSources: DialogueState['slotSources'] = {};
  for (const [slot, value] of Object.entries(input.slots)) {
    if (value !== undefined && value !== null && String(value).length > 0) slotSources[slot] = 'user';
  }
  return {
    askedSlots: [...asked],
    askedCounts,
    skippedSlots: [...skipped],
    rejectedProposals,
    slotSources,
    confirmed,
    ...(lastAct ? { lastAct } : {}),
  };
}

/**
 * 从最近的追问消息与用户回复中解析「待确认建议值」。
 * 只有明确的肯定回复才算接受；含糊回复一律视为未确认（不写入槽位）。
 */
export function resolvePendingProposal(messages: readonly HistoryMessage[]): PendingProposal | null {
  let pending: { slot: string; value: unknown } | null = null;
  for (const message of messages) {
    const structured = message.structured ?? {};
    if (message.role === 'assistant') {
      if (typeof structured.askedSlot === 'string' && structured.proposalValue !== undefined) {
        pending = { slot: structured.askedSlot, value: structured.proposalValue };
      }
      continue;
    }
    if (message.role !== 'user' || !pending) continue;
    if (isAffirmative(message.text)) return { slot: pending.slot, value: pending.value, accepted: true, rejected: false };
    if (isNegative(message.text)) return { slot: pending.slot, value: pending.value, accepted: false, rejected: true };
    pending = null;
  }
  return null;
}

/**
 * 澄清选择：缺多个槽位时只问一个，且优先问「没问过的、必填优先级最高的」。
 * 全部问过仍缺失则返回 null，交由调用方走 recover/人工兜底。
 */
export function pickClarificationSlot(intent: Intent, missing: readonly string[], state: DialogueState): string | null {
  const required = REQUIRED_SLOTS[intent] ?? [];
  const ordered = [...missing].sort((left, right) => {
    const leftIndex = required.indexOf(left);
    const rightIndex = required.indexOf(right);
    return (leftIndex === -1 ? 999 : leftIndex) - (rightIndex === -1 ? 999 : rightIndex);
  });
  for (const slot of ordered) {
    if (!state.askedSlots.includes(slot)) return slot;
  }
  return null;
}

/** 无模型决策时的确定性动作推导（保持现网行为）。 */
export function deriveAct(intent: Intent, options: { hasChoices: boolean; missing: readonly string[] }): TurnAct {
  if (intent === 'social' || intent === 'capability_help' || intent === 'unsupported_topic') return 'refuse';
  if (intent === 'refine_choices') return 'refine';
  if (options.missing.length > 0) return 'clarify';
  if (options.hasChoices) return 'search';
  return 'confirm';
}
