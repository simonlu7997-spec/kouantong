/**
 * @ktt/domain-conversation / domain / need-mapping —— intent + slots → Need 草稿的纯映射。
 *
 * 设计约束（实施任务书 §3/§4/§5）：
 *  - Need 是意图快照，只到 draft；不建单、不 hold、不广播。
 *  - 不臆造人数、日期、尺码、预算、上下车点；缺槽位就返回 missing_slots。
 *  - 「帮我订今晚的餐厅」不得给 purchase 分支：当前不支持订座，应落到 discover。
 *  - handoff 只输出非敏感预填（地名 / 描述 / 日期 / 人数），绝不含手机号与坐标。
 */
import { buildHandoff, type Handoff, type Need } from '@ktt/contracts';
import type { AppLocale, Intent } from './intents-reexport.ts';

export type NeedMappingSource = 'chat' | 'page' | 'proactive';

export interface NeedMappingInput {
  intent: Intent;
  slots: Record<string, string | number | boolean | null>;
  locale: AppLocale;
  timeZone?: string;
  source?: NeedMappingSource;
  rawText?: string;
  /** 测试注入，保证可重复。 */
  needId?: string;
  now?: Date;
}

export type NeedMappingResult =
  | { ok: true; need: Need; handoff: Handoff; notice?: 'restaurant_no_booking' }
  | { ok: false; reason: 'unsupported_intent' }
  | { ok: false; reason: 'missing_slots'; missingSlots: string[] };

const DEFAULT_TIME_ZONE = 'Asia/Shanghai';

const LOCALE_TO_LANGUAGES: Record<AppLocale, Need['detectedLanguages']> = {
  'zh-CN': ['zh'],
  'ru-RU': ['ru'],
  'kk-KZ': ['kk'],
};

/** 「订餐厅」识别：用户想订座，但当前只支持找店 + 电话联系。 */
const RESTAURANT_PATTERN = /(餐厅|饭店|餐馆|馆子|ресторан|кафе|мейрамхана|асхана)/i;

function text(value: unknown): string | null {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function int(value: unknown): number | null {
  const raw = text(value);
  if (raw === null) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function dateOnly(value: unknown): string | null {
  const raw = text(value);
  if (raw === null) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
}

export function mapIntentToNeed(input: NeedMappingInput): NeedMappingResult {
  const now = input.now ?? new Date();
  const slots = input.slots ?? {};
  const envelope = {
    needId: input.needId ?? crypto.randomUUID(),
    stage: 'draft' as const,
    source: input.source ?? 'chat',
    localeHint: input.locale,
    detectedLanguages: LOCALE_TO_LANGUAGES[input.locale],
    timeZone: input.timeZone ?? DEFAULT_TIME_ZONE,
    version: 1,
    createdAt: now.toISOString(),
    ...(input.rawText ? { rawText: input.rawText.slice(0, 2000) } : {}),
  };

  // ── 代搜：商品描述必填 ──
  if (input.intent === 'search_product') {
    const query = text(slots.query);
    if (!query) return { ok: false, reason: 'missing_slots', missingSlots: ['query'] };
    const budgetMaxFen = int(slots.budgetMaxFen);
    const need: Need = {
      ...envelope,
      kind: 'purchase',
      query,
      ...(int(slots.quantity) !== null ? { quantity: int(slots.quantity) as number } : {}),
      ...(budgetMaxFen !== null ? { budgetMax: { amountMinor: budgetMaxFen, currency: 'CNY' } } : {}),
      ...(dateOnly(slots.neededBy) ? { neededBy: dateOnly(slots.neededBy) as string } : {}),
      ...(text(slots.specifications) ? { specifications: text(slots.specifications) as string } : {}),
    };
    return { ok: true, need, handoff: buildHandoff(need) };
  }

  // ── 叫车：上下车地名必填；坐标可选且不由对话生成 ──
  if (input.intent === 'request_ride') {
    const origin = text(slots.origin);
    const destination = text(slots.destination);
    const missing: string[] = [];
    if (!origin) missing.push('origin');
    if (!destination) missing.push('destination');
    if (missing.length > 0) return { ok: false, reason: 'missing_slots', missingSlots: missing };
    const passengers = int(slots.passengerCount);
    const need: Need = {
      ...envelope,
      kind: 'ride',
      origin: { text: origin as string },
      destination: { text: destination as string },
      ...(passengers !== null ? { passengers } : {}),
      ...(text(slots.luggageNote) ? { luggageNote: text(slots.luggageNote) as string } : {}),
      contactPolicy: 'reveal_once_after_driver_contact',
    };
    return { ok: true, need, handoff: buildHandoff(need) };
  }

  // ── 订房：日期/房间/人数必须齐全；「订餐厅」改走 discover ──
  if (input.intent === 'book_hotel') {
    const query = text(slots.query);
    const raw = input.rawText ?? '';
    if (query && RESTAURANT_PATTERN.test(query)) {
      const need: Need = { ...envelope, kind: 'discover', query, category: 'restaurant' };
      return { ok: true, need, handoff: buildHandoff(need), notice: 'restaurant_no_booking' };
    }
    if (!query && RESTAURANT_PATTERN.test(raw)) {
      const need: Need = { ...envelope, kind: 'discover', category: 'restaurant' };
      return { ok: true, need, handoff: buildHandoff(need), notice: 'restaurant_no_booking' };
    }
    const checkIn = dateOnly(slots.checkIn);
    const checkOut = dateOnly(slots.checkOut);
    const rooms = int(slots.roomCount);
    const guests = int(slots.guestCount);
    const missing: string[] = [];
    if (!checkIn) missing.push('checkIn');
    if (!checkOut) missing.push('checkOut');
    if (rooms === null) missing.push('roomCount');
    if (guests === null) missing.push('guestCount');
    if (missing.length > 0) return { ok: false, reason: 'missing_slots', missingSlots: missing };
    const need: Need = {
      ...envelope,
      kind: 'stay',
      checkIn: checkIn as string,
      checkOut: checkOut as string,
      rooms: rooms as number,
      guests: guests as number,
    };
    return { ok: true, need, handoff: buildHandoff(need) };
  }

  // ── 发现：找店（酒店/餐饮/休闲）──
  if (input.intent === 'find_food' || input.intent === 'find_leisure' || input.intent === 'find_hotel') {
    const query = text(slots.query);
    const category =
      input.intent === 'find_food' ? 'restaurant' : input.intent === 'find_leisure' ? 'leisure' : undefined;
    const partySize = int(slots.guestCount);
    const need: Need = {
      ...envelope,
      kind: 'discover',
      ...(query ? { query } : {}),
      ...(category ? { category } : {}),
      ...(partySize !== null ? { partySize } : {}),
    };
    return { ok: true, need, handoff: buildHandoff(need) };
  }

  return { ok: false, reason: 'unsupported_intent' };
}
