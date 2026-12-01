/**
 * @ktt/domain-conversation / domain / slot-extraction —— 确定性计数抽取（任务 C）。
 *
 * 现实问题：模型经常只抽地点/意图，漏掉「2 个人」「3 间房」这类计数，
 * 导致后续的槽位冲突检测永远没有数据可比（前一轮根本没填过这个槽位）。
 * 这里只补**模型没给**的计数槽位，绝不覆盖模型已给的值；纯文本规则，不调用模型。
 */
import type { Intent } from './intents.ts';
import { knownSlots } from './slots.ts';

interface CountRule {
  slot: string;
  intents: readonly Intent[];
  pattern: RegExp;
  max: number;
}

const COUNT_RULES: readonly CountRule[] = [
  // 叫车：乘车人数
  { slot: 'passengerCount', intents: ['request_ride'], pattern: /(\d{1,2})\s*(?:个?人|位|пассажир|адам)/i, max: 20 },
  // 住宿/餐饮：用餐或入住人数
  {
    slot: 'guestCount',
    intents: ['find_hotel', 'book_hotel', 'find_food', 'find_leisure'],
    pattern: /(\d{1,2})\s*(?:个?人|位|гост|адам)/i,
    max: 20,
  },
  // 住宿：房间数
  {
    slot: 'roomCount',
    intents: ['find_hotel', 'book_hotel'],
    pattern: /(\d{1,2})\s*(?:间|个房间|номер)/i,
    max: 20,
  },
  // 代搜：商品数量
  { slot: 'quantity', intents: ['search_product'], pattern: /(\d{1,4})\s*(?:个|件|套|шт)/i, max: 999 },
];

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || String(value).length === 0;
}

/**
 * 补齐模型漏抽的计数槽位。只填空白槽位，不覆盖、不猜测。
 */
export function extractCountSlots(
  intent: Intent,
  text: string,
  current: Record<string, string | number | boolean | null>,
): Record<string, string | number | boolean | null> {
  const allowed = new Set(knownSlots(intent));
  const result = { ...current };
  for (const rule of COUNT_RULES) {
    if (!rule.intents.includes(intent) || !allowed.has(rule.slot)) continue;
    if (!isEmpty(result[rule.slot])) continue;
    const match = rule.pattern.exec(text);
    if (!match) continue;
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value <= 0 || value > rule.max) continue;
    result[rule.slot] = value;
  }
  return result;
}
