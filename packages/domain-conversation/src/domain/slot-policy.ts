/**
 * @ktt/domain-conversation / domain / slot-policy —— 澄清选择与建议值确认（智能层 v1 §7.4 / §7.5）。
 *
 * 原则：
 * - 模型可以报告“还缺什么”，但**先问哪一个**由代码决定，且一次只问一个核心问题；
 * - 同一槽位问过一次仍未得到回答时，不原样重复追问；
 * - 用户说“不知道 / 随便 / 没有要求”时，可选字段跳过；必填字段走页面 handoff，不能死循环；
 * - 建议值只能来自白名单，且必须显式确认；用户拒绝后本次会话不再建议同一个值。
 */
import type { Intent } from './intents.ts';
import { OPTIONAL_SLOTS, REQUIRED_SLOTS } from './slots.ts';
import type { DialogueState } from './turn-decision.ts';

/** §7.5：强相关字段对——两者都缺且都没问过时，合并成一句问。 */
const CLARIFY_PAIRS: Partial<Record<Intent, ReadonlyArray<readonly [string, string]>>> = {
  find_hotel: [['checkIn', 'checkOut']],
  book_hotel: [['checkIn', 'checkOut']],
  request_ride: [['origin', 'destination']],
};

/**
 * 返回可以合并提问的字段对；没有则 null。
 * 条件：两个槽位都在 missing 里，且都还没被问过（避免合并后重复追问）。
 */
export function pickClarificationPair(
  intent: Intent,
  missing: readonly string[],
  state: DialogueState,
): readonly [string, string] | null {
  for (const pair of CLARIFY_PAIRS[intent] ?? []) {
    const [first, second] = pair;
    if (!missing.includes(first) || !missing.includes(second)) continue;
    if ((state.askedCounts[first] ?? 0) > 0 || (state.askedCounts[second] ?? 0) > 0) continue;
    return pair;
  }
  return null;
}

export type ClarificationOutcome =
  | { kind: 'ask'; slot: string }
  | { kind: 'handoff'; reason: 'asked_and_unanswered' | 'declined_by_user' | 'exhausted'; slots: string[] };

/**
 * §7.5 优先级：执行必需 → 猜错损失高 → 能显著缩小候选 → 仅影响排序。
 * 数值越小越先问；未列出的槽位排在最后。
 */
const SLOT_PRIORITY: Partial<Record<Intent, Record<string, number>>> = {
  find_hotel: { checkIn: 10, checkOut: 11, area: 30, priceMaxFen: 31, roomCount: 40, guestCount: 41 },
  book_hotel: { checkIn: 10, checkOut: 11, roomCount: 20, guestCount: 30 },
  request_ride: { origin: 10, destination: 11, passengers: 40 },
  search_product: { query: 10, budgetMaxFen: 30, specifications: 31, quantity: 40 },
  track_order: { orderNo: 10 },
  call_merchant: { merchantRef: 10 },
  navigate_merchant: { merchantRef: 10 },
  translate_short_text: { text: 10, targetLocale: 30 },
};

/** 猜错代价高的槽位：问过一次没得到答案就不能再猜，必须交给页面确认。 */
const HIGH_COST_SLOTS = new Set([
  'checkIn',
  'checkOut',
  'origin',
  'destination',
  'orderNo',
  'contactPhone',
  'quantity',
  'roomCount',
]);

function priorityOf(intent: Intent, slot: string, index: number): number {
  return SLOT_PRIORITY[intent]?.[slot] ?? 100 + index;
}

/**
 * 选择下一个要追问的槽位。返回 handoff 表示「不要再自动追问」。
 */
export function selectNextClarification(
  intent: Intent,
  missing: readonly string[],
  state: DialogueState,
): ClarificationOutcome {
  const required = REQUIRED_SLOTS[intent] ?? [];
  const optional = OPTIONAL_SLOTS[intent] ?? [];
  const ordered = [...missing].sort((left, right) => {
    const li = required.indexOf(left);
    const ri = required.indexOf(right);
    // 必填优先于可选，再按风险优先级。
    const lb = li === -1 ? 1 : 0;
    const rb = ri === -1 ? 1 : 0;
    if (lb !== rb) return lb - rb;
    return priorityOf(intent, left, li === -1 ? 0 : li) - priorityOf(intent, right, ri === -1 ? 0 : ri);
  });

  for (const slot of ordered) {
    const askedCount = state.askedCounts[slot] ?? 0;
    const skipped = state.skippedSlots.includes(slot);
    const isOptional = optional.includes(slot) && !required.includes(slot);
    if (isOptional) continue; // 可选槽位不进澄清，避免为排序字段增加轮次
    if (skipped) {
      // 用户明确说过不知道：必填字段不再重复问，交页面表单。
      return { kind: 'handoff', reason: 'declined_by_user', slots: ordered };
    }
    if (askedCount > 0 && HIGH_COST_SLOTS.has(slot)) {
      return { kind: 'handoff', reason: 'asked_and_unanswered', slots: ordered };
    }
    if (askedCount > 0) continue; // 低风险槽位问过一次没答上，换个问法前先问别的
    return { kind: 'ask', slot };
  }
  return { kind: 'handoff', reason: 'exhausted', slots: ordered };
}

/** 用户放弃回答的表达（三语）；只匹配短句，避免把正常陈述误判为跳过。 */
const SKIP_PATTERNS = [
  // 必须整句匹配：像「随便看看有什么宾馆」是真实需求，不是放弃回答。
  /^(不知道|不清楚|不确定|随便|都行|都可以|无所谓|没要求|没有要求|不用了|你决定|你看着办)(吧|啊|呀|呢|了|哦)?[。.!！]?$/,
  /^(не\s*знаю|без\s*разницы|не\s*важно|любой|как\s*хотите|не\s*уверен)[.!]?$/i,
  /^(білмеймін|маңызды\s*емес|кез\s*келген|өзіңіз\s*шешіңіз)[.!]?$/i,
];

export function isSkipUtterance(text: string): boolean {
  const normalized = text.trim();
  if (normalized.length === 0 || normalized.length > 20) return false;
  return SKIP_PATTERNS.some((pattern) => pattern.test(normalized));
}

/** 确认建议值的肯定表达。 */
const AFFIRMATIVE_PATTERNS = [
  /^(好|好的|可以|行|是|是的|对|对的|没问题|就这个|就这样|嗯)\s*[。.!！]?$/,
  /^(ok|okay|yes|sure|fine|go\s*ahead)\s*[.!]?$/i,
  /^(жарайды|иә|дұрыс|болады)\s*[.!]?$/i,
];

/** 拒绝建议值的否定表达。 */
const NEGATIVE_PATTERNS = [
  /^(不|不对|不是|不要|不用|不行|换一个|不要这个|算了)\s*[。.!！]?$/,
  /^(no|nope|not\s*this|change\s*it)\s*[.!]?$/i,
  /^(жоқ|болмайды|басқа)\s*[.!]?$/i,
];

export function isAffirmative(text: string): boolean {
  const normalized = text.trim();
  if (normalized.length === 0 || normalized.length > 20) return false;
  return AFFIRMATIVE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isNegative(text: string): boolean {
  const normalized = text.trim();
  if (normalized.length === 0 || normalized.length > 20) return false;
  return NEGATIVE_PATTERNS.some((pattern) => pattern.test(normalized));
}
