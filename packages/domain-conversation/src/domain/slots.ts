/**
 * @ktt/domain-conversation / domain / slots —— 槽位规则与澄清问句（§4.4 / §10.9）。
 *
 *  - 每个意图声明必填槽位；缺槽位时只问「一个最必要的问题」；
 *  - 澄清问句按 locale 输出（zh-CN / ru-RU / kk-KZ）。
 */
import type { AppLocale, Intent } from './intents-reexport.ts';
import { kttCalendarDate } from '@ktt/contracts';
import type { KttCalendarDate } from '@ktt/contracts';
import { extractPreferences } from './preferences.ts';
import { routeMerchantSearchSemantics } from './merchant-search-semantics.ts';
import type { MerchantDomain } from './merchant-search-semantics.ts';

export type { AppLocale } from './intents-reexport.ts';

/** 意图 → 必填槽位（按提问优先级排序）。 */
export const REQUIRED_SLOTS: Record<Intent, readonly string[]> = {
  find_hotel: ['checkIn', 'checkOut'],
  book_hotel: ['checkIn', 'checkOut', 'roomCount'],
  find_food: [],
  find_leisure: [],
  search_product: ['query'],
  track_order: ['orderNo'],
  call_merchant: ['merchantRef'],
  navigate_merchant: ['merchantRef'],
  translate_short_text: ['text'],
  human_help: [],
  // Task 33：非业务意图不要求任何必填槽位。
  social: [],
  capability_help: [],
  unsupported_topic: [],
  refine_choices: [],
  // v1.0.20：叫车必须知道上下车地点；取消/查询取当前会话活动单，无需用户提供 id。
  request_ride: ['origin', 'destination'],
  cancel_ride: [],
  ride_status: [],
};

/**
 * 意图 → 可选槽位（模型可给，不强制）。
 * §4.4 名称/关键词契约：find_hotel / find_food / find_leisure 的 query 为**可选**名称槽位，
 * 缺省绝不进入 Clarifying；search_product 的 query 仍是必填（见 REQUIRED_SLOTS），二者不共用规则。
 */
export const OPTIONAL_SLOTS: Record<Intent, readonly string[]> = {
  find_hotel: [
    'query', 'roomCount', 'guestCount', 'priceMaxFen', 'parkingTag', 'area',
    // Phase 1：房型/床位/容量与明确店名分离（不再一律塞进 query）。
    'merchantName', 'bedCount', 'bedType', 'capacityMin', 'roomTypeName', 'openNow',
  ],
  book_hotel: ['guestCount', 'contactPhone', 'specialRequests'],
  find_food: [
    'query', 'cuisine', 'area', 'halal', 'language',
    // Phase 1：菜系代码 / 菜品项目 / 就餐条件。
    'merchantName', 'cuisineCodes', 'offeringTerms', 'partySize', 'privateRoom', 'parkingTag', 'openNow',
  ],
  find_leisure: [
    'query', 'kind', 'area', 'language',
    // Phase 1：多品类 + 具体服务项目 + 属性条件。
    'merchantName', 'kindCodes', 'offeringTerms', 'partySize', 'privateRoom', 'halal', 'parkingTag', 'openNow',
  ],
  search_product: ['budgetMaxFen', 'neededBy', 'specifications', 'quantity'],
  track_order: [],
  call_merchant: [],
  navigate_merchant: [],
  translate_short_text: ['targetLocale'],
  human_help: [],
  social: [],
  capability_help: [],
  unsupported_topic: [],
  refine_choices: [],
  request_ride: ['passengerCount', 'luggageNote', 'originLat', 'originLng'],
  cancel_ride: [],
  ride_status: [],
};

export function knownSlots(intent: Intent): readonly string[] {
  return [...REQUIRED_SLOTS[intent], ...OPTIONAL_SLOTS[intent]];
}

/** 数组槽位值规范化为字符串时的分隔符（specifications: ["透明","防摔"] → "透明、防摔"）。 */
export const SLOT_VALUE_SEPARATOR = '、';

/** 需要数值形状的槽位：金额以「分」为整数、计数为整数（对齐既有 asFenAmount / asPositiveInt 的输入形状）。 */
export const NUMERIC_SLOTS: ReadonlySet<string> = new Set([
  'roomCount',
  'guestCount',
  'passengerCount',
  'priceMaxFen',
  'budgetMaxFen',
  'quantity',
  // Phase 1：结构化搜索语义的计数槽位。
  'bedCount',
  'partySize',
  'capacityMin',
]);

/**
 * 模型常用别名 → 候选规范槽位名（按顺序命中该意图的已知槽位）。
 * 只做词汇归一，不做业务推断：解析不到该意图的已知槽位即安全丢弃。
 */
export const SLOT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  product: ['query'],
  products: ['query'],
  item: ['query'],
  keyword: ['query'],
  keywords: ['query'],
  attributes: ['specifications'],
  attribute: ['specifications'],
  specs: ['specifications'],
  spec: ['specifications'],
  detail: ['specifications'],
  details: ['specifications'],
  budget: ['budgetMaxFen'],
  budgetmax: ['budgetMaxFen'],
  budgetmaxfen: ['budgetMaxFen'],
  price: ['priceMaxFen', 'budgetMaxFen'],
  maxprice: ['priceMaxFen', 'budgetMaxFen'],
  count: ['quantity'],
  guests: ['guestCount'],
  guest: ['guestCount'],
  people: ['guestCount'],
  persons: ['guestCount'],
  rooms: ['roomCount'],
  checkin: ['checkIn'],
  'check-in': ['checkIn'],
  arrival: ['checkIn'],
  checkout: ['checkOut'],
  'check-out': ['checkOut'],
  departure: ['checkOut'],
  orderno: ['orderNo'],
  orderid: ['orderNo'],
  order: ['orderNo'],
  merchant: ['merchantRef'],
  targetlocale: ['targetLocale'],
  language: ['targetLocale'],
  lang: ['targetLocale'],
  neededby: ['neededBy'],
  deadline: ['neededBy'],
};

/** 把模型给的槽位名归一到该意图的规范槽位名；无法归一返回 null（调用方安全丢弃）。 */
export function resolveCanonicalSlot(intent: Intent, key: string): string | null {
  const allowed = new Set(knownSlots(intent));
  const trimmed = key.trim();
  if (allowed.has(trimmed)) return trimmed;
  const candidates = SLOT_ALIASES[trimmed.toLowerCase()];
  if (candidates) {
    for (const candidate of candidates) {
      if (allowed.has(candidate)) return candidate;
    }
  }
  return null;
}

function coerceScalar(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean') return value;
  return undefined;
}

/** 标量或标量数组 → 规范槽位形状；无法规范化的项丢弃（返回 undefined，不整体作废）。 */
function coerceSlotValue(slot: string, value: unknown): string | number | boolean | undefined {
  const scalars: Array<string | number | boolean> = [];
  const collect = (input: unknown): void => {
    const coerced = coerceScalar(input);
    if (coerced !== undefined) scalars.push(coerced);
  };
  if (Array.isArray(value)) {
    for (const item of value) collect(item);
  } else {
    collect(value);
  }
  if (scalars.length === 0) return undefined;
  if (NUMERIC_SLOTS.has(slot)) {
    for (const item of scalars) {
      if (typeof item === 'number') return item;
      const parsed = Number(item);
      if (Number.isFinite(parsed)) return parsed;
    }
    return undefined;
  }
  if (scalars.length === 1) return scalars[0];
  return scalars.map((item) => String(item)).join(SLOT_VALUE_SEPARATOR);
}

/**
 * 解析器容错：把模型原始槽位（标量或标量数组、可能带非规范槽位名）规范化为规范槽位形状。
 *  - 槽位名：规范名优先，其次别名归一，仍无法归一即丢弃该槽位（不整体降级）；
 *  - 值：标量直接采用；数组按分隔符拼接为字符串；数值槽位取首个可转为数字的标量；
 *  - 无法规范化的项一律丢弃；缺失的必填槽位由调用方按 REQUIRED_SLOTS 记入 missingRequiredSlots 走澄清。
 */
export function normalizeModelSlots(
  intent: Intent,
  raw: Record<string, unknown> | undefined,
): Record<string, string | number | boolean | null> {
  const result: Record<string, string | number | boolean | null> = {};
  if (!raw) return result;
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const slot = resolveCanonicalSlot(intent, rawKey);
    if (slot === null) continue;
    if (result[slot] !== undefined) continue;
    const coerced = coerceSlotValue(slot, rawValue);
    if (coerced === undefined) continue;
    result[slot] = coerced;
  }
  return result;
}

// ——————————————————————————————————————————————————————————————
// 日期归一化（Task 26 / §4.4）：确定性实现，不依赖 LLM。
// 时区口径集中在此：所有「今天 / 明天 / завтра / ертең」等相对表达均按 Asia/Shanghai（UTC+8）解析，
// 避免 +08:00 散落到调用方。
// ——————————————————————————————————————————————————————————————

// 时区常量与日历换算的唯一事实来源在 @ktt/contracts（审查 P3-1 统一口径），此处复用并保持既有导出。
export { KTT_TIMEZONE, KTT_UTC_OFFSET_MINUTES, kttCalendarDate } from '@ktt/contracts';
export type { KttCalendarDate } from '@ktt/contracts';

function pad2(value: number): string {
  return value < 10 ? '0' + String(value) : String(value);
}

function formatIso(year: number, month: number, day: number): string {
  return String(year) + '-' + pad2(month) + '-' + pad2(day);
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year && probe.getUTCMonth() + 1 === month && probe.getUTCDate() === day
  );
}

/** ISO 日期加减天数（按 UTC 日历推进，规避本地时区与夏令时影响）。 */
export function addDaysIso(iso: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const base = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return formatIso(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate());
}

const CN_DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  '〇': 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** 中文数字（含 两 / 十 / 十一）→ 整数；无法解析返回 null。 */
export function chineseNumber(text: string): number | null {
  if (/^\d+$/.test(text)) return Number(text);
  if (text.length === 1 && CN_DIGITS[text] !== undefined) return CN_DIGITS[text];
  const ten = /^([一二两三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(text);
  if (ten) {
    const tens = ten[1] ? (CN_DIGITS[ten[1]] ?? 0) : 1;
    const ones = ten[2] ? (CN_DIGITS[ten[2]] ?? 0) : 0;
    return tens * 10 + ones;
  }
  return null;
}

const RU_NUMBERS: Readonly<Record<string, number>> = {
  один: 1,
  одну: 1,
  одна: 1,
  два: 2,
  две: 2,
  три: 3,
  четыре: 4,
  пять: 5,
  шесть: 6,
  семь: 7,
  восемь: 8,
  девять: 9,
  десять: 10,
};

const KK_NUMBERS: Readonly<Record<string, number>> = {
  бір: 1,
  екі: 2,
  'үш': 3,
  'төрт': 4,
  бес: 5,
  алты: 6,
  'жеті': 7,
  'сегіз': 8,
  'тоғыз': 9,
  он: 10,
};

/** 相对日期词 → 距今天的偏移天数；长词必须排在短词之前（大后天 → 后天）。 */
const RELATIVE_DAYS: ReadonlyArray<readonly [string, number]> = [
  ['大后天', 3],
  ['大後天', 3],
  ['后天', 2],
  ['後天', 2],
  ['明天', 1],
  ['明日', 1],
  ['今天', 0],
  ['今日', 0],
  ['当天', 0],
  ['當天', 0],
  ['послезавтра', 2],
  ['завтра', 1],
  ['сегодня', 0],
  ['бүрсігүні', 2],
  ['ертең', 1],
  ['бүгін', 0],
];

function withinYear(today: KttCalendarDate, month: number, day: number): string | null {
  if (isValidYmd(today.year, month, day)) {
    const iso = formatIso(today.year, month, day);
    if (iso >= today.iso) return iso;
  }
  if (isValidYmd(today.year + 1, month, day)) return formatIso(today.year + 1, month, day);
  return null;
}

/**
 * 自然语言日期 → ISO（YYYY-MM-DD）；无法归一返回 null（调用方视为未填，绝不把原文塞进槽位）。
 * 支持清单（大小写不敏感，可出现在句子中）：
 *  - 绝对：2026-10-10 / 2026/10/10 / 2026.10.10 / 2026年10月10日 / 10月10号 / 10月10日 / 10-10 / 10.10
 *  - 中文相对：今天、明日、明天、后天、大后天、N天后
 *  - 俄语相对：сегодня、завтра、послезавтра
 *  - 哈语相对：бүгін、ертең、бүрсігүні
 *  - 仅日号：10号 / 10日（当天/当月已过则顺延）
 */
export function resolveDateExpression(value: string, now: Date): string | null {
  const text = value.trim();
  if (text.length === 0) return null;
  const today = kttCalendarDate(now);

  // 1) 带年份的显式日期：2026-10-10 / 2026/10/10 / 2026.10.10
  let match = /(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})/.exec(text);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (isValidYmd(year, month, day)) return formatIso(year, month, day);
  }

  // 2) 中文年月日：2026年10月10日
  match = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/.exec(text);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (isValidYmd(year, month, day)) return formatIso(year, month, day);
  }

  // 3) 中文月日（无年份）：10月10号
  match = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/.exec(text);
  if (match) return withinYear(today, Number(match[1]), Number(match[2]));

  // 4) 相对表达（先长后短，避免「后天」吞掉「大后天」）
  const lower = text.toLowerCase();
  for (const [word, offset] of RELATIVE_DAYS) {
    if (text.includes(word) || lower.includes(word.toLowerCase())) {
      return addDaysIso(today.iso, offset);
    }
  }

  // 5) N 天后
  match = /(\d+|[一二两三四五六七八九十]+)\s*天\s*(?:之)?后/.exec(text);
  if (match) {
    const nights = chineseNumber(match[1] ?? '');
    if (nights !== null && nights >= 0 && nights <= 365) return addDaysIso(today.iso, nights);
  }

  // 6) 纯月-日：10-10 / 10.10 / 10/10
  match = /(?:^|\D)(\d{1,2})\s*[-/.]\s*(\d{1,2})(?:\D|$)/.exec(text);
  if (match) {
    const month = Number(match[1]);
    const day = Number(match[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return withinYear(today, month, day);
  }

  // 7) 仅日号：10号 / 10日（当月已过则顺延到下个月，最多尝试 4 个月）
  match = /(\d{1,2})\s*[日号]/.exec(text);
  if (match) {
    const day = Number(match[1]);
    if (day >= 1 && day <= 31) {
      let year = today.year;
      let month = today.month;
      if (isValidYmd(year, month, day) && formatIso(year, month, day) >= today.iso) {
        return formatIso(year, month, day);
      }
      for (let step = 0; step < 4; step += 1) {
        month += 1;
        if (month > 12) {
          month = 1;
          year += 1;
        }
        if (isValidYmd(year, month, day)) return formatIso(year, month, day);
      }
    }
  }

  return null;
}

/** 从自然语言片段解析「住几晚」；无法解析返回 null。支持：两晚 / 3天 / 2 nights / на две ночи / екі түн。 */
export function resolveNightCount(value: string): number | null {
  const text = value.trim().toLowerCase();
  if (text.length === 0) return null;
  const bounded = (n: number | null): number | null => (n !== null && n >= 1 && n <= 30 ? n : null);

  let match = /(\d+|[一二两三四五六七八九十]+)\s*(?:个)?晚(?:上)?/.exec(text);
  if (match) {
    const nights = bounded(chineseNumber(match[1] ?? ''));
    if (nights !== null) return nights;
  }

  match = /住\s*(\d+|[一二两三四五六七八九十]+)\s*天/.exec(text);
  if (match) {
    const nights = bounded(chineseNumber(match[1] ?? ''));
    if (nights !== null) return nights;
  }

  match = /(\d+)\s*night/.exec(text);
  if (match) {
    const nights = bounded(Number(match[1]));
    if (nights !== null) return nights;
  }

  match = /(\d+|[а-яё]+)\s*ноч(?:ей|и|ь)?/.exec(text);
  if (match) {
    const token = match[1] ?? '';
    const nights = bounded(/^\d+$/.test(token) ? Number(token) : (RU_NUMBERS[token] ?? null));
    if (nights !== null) return nights;
  }

  match = /(\d+|[а-яәғқңөұүһі]+)\s*түн/.exec(text);
  if (match) {
    const token = match[1] ?? '';
    const nights = bounded(/^\d+$/.test(token) ? Number(token) : (KK_NUMBERS[token] ?? null));
    if (nights !== null) return nights;
  }

  return null;
}

export interface NormalizeSlotsOptions {
  /** 解析相对日期的基准时刻；缺省为当前时间（调用方应注入 clock 以保证确定性）。 */
  now?: Date;
  /** 用户原始文本；用于从「住两晚」等表达推导退房日期。 */
  text?: string;
  /**
   * Phase 1 / MERCHANT_SEMANTIC_SEARCH_MODE=on：把 query 从「店名」升格为受控语义。
   * 缺省 false，完全保持旧行为（§11：关掉开关即回滚）。
   */
  semanticSearch?: boolean;
}

const HOTEL_DATE_INTENTS: ReadonlySet<Intent> = new Set<Intent>(['find_hotel', 'book_hotel']);

/**
 * 只保留该意图已知槽位，丢弃模型夹带的未知字段；
 * 住宿意图额外做：自然语言日期 → ISO 归一（无法归一即视为未填），并按「入住日 + 住几晚」推导退房日。
 */

/** 入住/退房语义关键词（用于把多段日期分配到正确槽位）。 */
const CHECK_IN_HINTS = ['入住', '入到', '抵达', '到达', '到店', 'check in', 'checkin', 'заезд', 'кіру'];
const CHECK_OUT_HINTS = ['离开', '退房', '离店', '走', '返程', 'check out', 'checkout', 'выезд', 'шығу'];

function hasAny(text: string, hints: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return hints.some((hint) => text.includes(hint) || lower.includes(hint.toLowerCase()));
}

/**
 * 确定性兜底：模型漏抽 checkIn/checkOut 时，从用户原文里提取日期。
 *  - 按标点切段，逐段用 resolveDateExpression 解析；
 *  - 命中「入住/抵达」的段 → checkIn，命中「离开/退房」的段 → checkOut；
 *  - 无关键词标记时，按出现顺序：第一个 → checkIn，第二个 → checkOut；
 *  - 只有一段且无退房关键词 → 视为 checkIn。
 * 绝不猜测：解析不出就返回空对象。
 */
export function extractHotelDatesFromText(
  text: string,
  now: Date,
): { checkIn?: string; checkOut?: string } {
  const trimmed = text.trim();
  if (trimmed.length === 0) return {};
  const segments = trimmed
    .split(/[，,。；;\n]+|(?=\s然后\s)|(?=\s再\s)/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  const parsed: Array<{ iso: string; index: number; inHint: boolean; outHint: boolean }> = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const iso = resolveDateExpression(segment, now);
    if (iso === null) continue;
    parsed.push({
      iso,
      index,
      inHint: hasAny(segment, CHECK_IN_HINTS),
      outHint: hasAny(segment, CHECK_OUT_HINTS),
    });
  }
  if (parsed.length === 0) return {};
  const result: { checkIn?: string; checkOut?: string } = {};
  const explicitIn = parsed.find((entry) => entry.inHint);
  const explicitOut = parsed.find((entry) => entry.outHint);
  if (explicitIn) result.checkIn = explicitIn.iso;
  if (explicitOut && explicitOut.iso !== result.checkIn) result.checkOut = explicitOut.iso;
  if (result.checkIn === undefined && result.checkOut === undefined) {
    result.checkIn = parsed[0]!.iso;
    if (parsed.length > 1) {
      const later = parsed.slice(1).find((entry) => entry.iso >= result.checkIn!);
      if (later) result.checkOut = later.iso;
    }
  } else if (result.checkIn === undefined) {
    // 只有明确的退房日期：若另有未标记日期且早于它，作为入住日。
    const earlier = parsed.find((entry) => !entry.outHint && entry.iso < result.checkOut!);
    if (earlier) result.checkIn = earlier.iso;
  } else if (result.checkOut === undefined && parsed.length > 1) {
    const later = parsed.find((entry) => entry.iso > result.checkIn!);
    if (later) result.checkOut = later.iso;
  }
  return result;
}

/**
 * 需要「商户名清洗」的意图：query 在这些意图里表示**商户名/关键词**，按店名做 ILIKE。
 * search_product 的 query 是**商品描述**，其中的「的」「宾馆」等是正常语义，
 * 不能套用商户名清洗（否则「明天到货的配件」会被削成「明天到货 配件」）。
 */
const MERCHANT_QUERY_INTENTS: ReadonlySet<Intent> = new Set<Intent>([
  'find_hotel',
  'find_food',
  'find_leisure',
]);

export function normalizeSlots(
  intent: Intent,
  raw: Record<string, string | number | boolean | null> | undefined,
  options: NormalizeSlotsOptions = {},
): Record<string, string | number | boolean | null> {
  const allowed = new Set(knownSlots(intent));
  const result: Record<string, string | number | boolean | null> = {};
  // 语义路由需要模型给出的**原始**实体短语：下面的通用守卫会删掉「清真川菜」这类
  // 含属性词的 query，若此时再读 result.query 会丢失菜系信息。
  const rawQuery = typeof raw?.query === 'string' ? raw.query : null;
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (allowed.has(key)) result[key] = value;
  }

  // ── 通用守卫（所有意图；必须位于住宿早退之前）────────────────────────────
  // 0a) 位置短语不得当商户名关键词：「市政府附近」不是店名，硬过滤必然 0 结果。
  const QUERY_PROXIMITY_MARKERS = ['附近', '周边', '周围', '旁边', '一带', '近旁', '跟前的'];
  // 0b) 属性短语不得当商户名关键词：语言、清真、停车、价格等是筛选属性。
  const QUERY_ATTRIBUTE_MARKERS = ['会俄语', '会哈语', '会哈萨克语', '俄语', '哈萨克语', '清真', '停车', '便宜', '实惠'];
  if (MERCHANT_QUERY_INTENTS.has(intent) && typeof result.query === 'string') {
    // v1.0.21：偏好形容词先剥离，再判定属性/位置短语。
    // 「无相居性价比高」→ query 收敛为「无相居」，并记下 pricePreference=budget；
    // 「性价比高的宾馆」→ remainder 为空 → 删掉 query，绝不拿形容词去 ILIKE 店名。
    const extracted = extractPreferences(result.query);
    if (extracted.priceBand !== null) result.pricePreference = extracted.priceBand;
    const remainder = extracted.remainder;
    if (remainder.length === 0) {
      delete result.query;
    } else if (
      QUERY_PROXIMITY_MARKERS.some((marker) => remainder.includes(marker)) ||
      QUERY_ATTRIBUTE_MARKERS.some((marker) => remainder.includes(marker))
    ) {
      delete result.query;
    } else {
      result.query = remainder;
    }
  }

  // 0c) 语言属性确定性抽取（v1.0.19）：文本含俄语/哈语/中文时补齐 language 槽位。
  if (allowed.has('language')) {
    const languageText = options.text ?? '';
    const explicit = typeof result.language === 'string' ? result.language.trim().toLowerCase() : '';
    if (explicit === 'ru' || explicit === 'kk' || explicit === 'zh') {
      result.language = explicit;
    } else if (/俄语|俄文|по-русски|russian/i.test(languageText)) {
      result.language = 'ru';
    } else if (/哈萨克语|哈语|қазақша|kazakh/i.test(languageText)) {
      result.language = 'kk';
    } else if (/中文|汉语|普通话/i.test(languageText)) {
      result.language = 'zh';
    } else if (result.language !== undefined) {
      delete result.language;
    }
  }

  // ── Phase 1：商户语义检索（§4 / §8）────────────────────────────────
  // query 不再等价于「商户名称」。命中受控语义后删除 query，避免执行器继续按店名 ILIKE；
  // 未命中的残留短语才作为 merchantName 交数据库精确匹配（名称优先，§5.1）。
  if (options.semanticSearch === true) {
    const domain: MerchantDomain | null =
      intent === 'find_hotel' ? 'hotel' : intent === 'find_food' ? 'restaurant' : intent === 'find_leisure' ? 'leisure' : null;
    if (domain !== null) {
      const routed = routeMerchantSearchSemantics({
        domain,
        term: rawQuery ?? (typeof result.query === 'string' ? result.query : null),
        text: options.text ?? rawQuery ?? null,
      });
      for (const [key, value] of Object.entries(routed.slots)) {
        if (allowed.has(key)) result[key] = value;
      }
      if (routed.consumedTerm) delete result.query;
    }
  }

  if (!HOTEL_DATE_INTENTS.has(intent)) return result;

  const now = options.now ?? new Date();

  // 1) 单值归一：自然语言 → YYYY-MM-DD；无法归一即视为未填（绝不把原文塞进槽位污染下游）。
  //    额外硬校验：住宿日期不得早于今天——模型可能编造过去年份（实测出现过 2024-06-01），
  //    此类值一律丢弃，交给下面的原文兜底重新解析。
  const todayIso = kttCalendarDate(now).iso;
  for (const slot of ['checkIn', 'checkOut'] as const) {
    const value = result[slot];
    if (typeof value !== 'string') continue;
    if (value.trim().length === 0) {
      delete result[slot];
      continue;
    }
    const iso = resolveDateExpression(value, now);
    if (iso !== null && iso >= todayIso) result[slot] = iso;
    else delete result[slot];
  }

  // 2) 兜底：模型漏抽时，从用户原文确定性提取入住/退房日期（不覆盖模型已给出的值）。
  if (options.text) {
    const fromText = extractHotelDatesFromText(options.text, now);
    if (result.checkIn === undefined && fromText.checkIn !== undefined) result.checkIn = fromText.checkIn;
    if (result.checkOut === undefined && fromText.checkOut !== undefined) result.checkOut = fromText.checkOut;
  }

  // 3) 推导：有入住日 + 时长表达（住两晚 / 3天 / на две ночи / екі түн）→ 推出退房日。
  const checkIn = result.checkIn;
  if (typeof checkIn === 'string' && result.checkOut === undefined) {
    const hints: string[] = [];
    if (options.text) hints.push(options.text);
    for (const value of Object.values(raw ?? {})) {
      if (typeof value === 'string') hints.push(value);
    }
    for (const hint of hints) {
      const nights = resolveNightCount(hint);
      if (nights !== null) {
        result.checkOut = addDaysIso(checkIn, nights);
        break;
      }
    }
  }

  return result;
}

function isFilled(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  return true;
}

/** 计算缺失的必填槽位（保持 REQUIRED_SLOTS 的优先级顺序）。 */
export function missingRequiredSlots(
  intent: Intent,
  slots: Record<string, unknown>,
): string[] {
  return REQUIRED_SLOTS[intent].filter((slot) => !isFilled(slots[slot]));
}

/** 合并多轮槽位：新值覆盖旧值，空值不覆盖已填值。 */
/** v1.0.19：文本派生槽位每轮重置，避免上一句的误抽污染后续检索。 */
const PER_TURN_RESET_SLOTS: ReadonlySet<string> = new Set([
  'query',
  'kind',
  // Phase 1：名称与床位是「本轮实体的产物」，上一轮的猜测不得污染下一轮；
  // cuisine 反过来必须跨轮保留（「先说吃川菜，再说要清真的」不得重置菜系）。
  'merchantName',
  'bedCount',
  'bedType',
  'language',
]);

export function mergeSlots(
  intent: Intent,
  previous: Record<string, unknown>,
  incoming: Record<string, string | number | boolean | null>,
): Record<string, string | number | boolean | null> {
  const merged: Record<string, string | number | boolean | null> = {};
  for (const slot of knownSlots(intent)) {
    const prev = previous[slot];
    const next = incoming[slot];
    if (isFilled(next)) {
      merged[slot] = next as string | number | boolean;
    } else if (!PER_TURN_RESET_SLOTS.has(slot) && isFilled(prev)) {
      merged[slot] = prev as string | number | boolean;
    }
  }
  return merged;
}

const QUESTIONS: Record<string, Record<AppLocale, string>> = {
  checkIn: { 'zh-CN': '请问入住日期是哪天？', 'ru-RU': 'На какую дату заезд?', 'kk-KZ': 'Қай күні кіресіз?' },
  checkOut: { 'zh-CN': '请问退房日期是哪天？', 'ru-RU': 'На какую дату выезд?', 'kk-KZ': 'Қай күні шығасыз?' },
  roomCount: { 'zh-CN': '需要几间房？', 'ru-RU': 'Сколько номеров нужно?', 'kk-KZ': 'Қанша бөлме керек?' },
  query: { 'zh-CN': '请描述一下要代搜的商品或规格。', 'ru-RU': 'Опишите товар или характеристики для поиска.', 'kk-KZ': 'Іздейтін тауарды немесе сипаттамасын жазыңыз.' },
  orderNo: { 'zh-CN': '请提供订单号。', 'ru-RU': 'Укажите номер заказа.', 'kk-KZ': 'Тапсырыс нөмірін жазыңыз.' },
  merchantRef: { 'zh-CN': '请问是哪家商家？', 'ru-RU': 'Какой именно продавец?', 'kk-KZ': 'Қай сатушы?' },
  text: { 'zh-CN': '请把需要翻译的短句发给我。', 'ru-RU': 'Пришлите фразу для перевода.', 'kk-KZ': 'Аударылатын сөйлемді жіберіңіз.' },
};

/** 单个最必要问题（找不到模板时给出通用追问）。 */
/**
 * §7.4：建议值必须让用户看见才允许确认。
 * 只追加一句确认提示，不引入任何价格/库存/可订性等业务事实。
 */
export function proposalSuffix(locale: AppLocale, value: string | number | boolean): string {
  const templates: Record<AppLocale, string> = {
    'zh-CN': '（可以先按「' + String(value) + '」来，回复「好」确认）',
    'ru-RU': '（Можно взять «' + String(value) + '»? Ответьте «хорошо», чтобы подтвердить）',
    'kk-KZ': '（«' + String(value) + '» деп алайық па? Растау үшін «жарайды» деп жазыңыз）',
  };
  return templates[locale];
}

const CONFLICT_SLOT_LABELS: Record<string, Record<AppLocale, string>> = {
  checkIn: { 'zh-CN': '入住日期', 'ru-RU': 'дата заезда', 'kk-KZ': 'кіру күні' },
  checkOut: { 'zh-CN': '退房日期', 'ru-RU': 'дата выезда', 'kk-KZ': 'шығу күні' },
  guestCount: { 'zh-CN': '人数', 'ru-RU': 'количество гостей', 'kk-KZ': 'қонақ саны' },
  roomCount: { 'zh-CN': '房间数', 'ru-RU': 'количество номеров', 'kk-KZ': 'бөлме саны' },
  passengerCount: { 'zh-CN': '乘车人数', 'ru-RU': 'количество пассажиров', 'kk-KZ': 'жолаушы саны' },
  quantity: { 'zh-CN': '数量', 'ru-RU': 'количество', 'kk-KZ': 'саны' },
  origin: { 'zh-CN': '上车地点', 'ru-RU': 'место посадки', 'kk-KZ': 'отыратын жер' },
  destination: { 'zh-CN': '下车地点', 'ru-RU': 'место высадки', 'kk-KZ': 'түсетін жер' },
};

/**
 * §7.2 冲突确认：隐式改值必须先确认，不能静默覆盖。
 * 只陈述两个值并给两个明确选择，不引入任何业务事实。
 */
export function conflictConfirmationQuestion(
  locale: AppLocale,
  slot: string,
  previousValue: unknown,
  nextValue: unknown,
): string {
  const label = CONFLICT_SLOT_LABELS[slot]?.[locale] ?? slot;
  const templates: Record<AppLocale, string> = {
    'zh-CN':
      '您刚才把「' + label + '」从 ' + String(previousValue) + ' 改成了 ' + String(nextValue) +
      '。确认按 ' + String(nextValue) + ' 吗？回复「好」确认，或回复「不用」保留原来的。',
    'ru-RU':
      'Вы изменили «' + label + '» с ' + String(previousValue) + ' на ' + String(nextValue) +
      '. Подтвердить новый вариант? Ответьте «хорошо» или «нет», чтобы оставить прежний.',
    'kk-KZ':
      '«' + label + '» мәнін ' + String(previousValue) + '-ден ' + String(nextValue) +
      '-ге өзгерттіңіз. Жаңа мәнді растайсыз ба? «жарайды» немесе «жоқ» деп жазыңыз.',
  };
  return templates[locale];
}

/**
 * §7.5：强相关字段合并成一条确认句（入住/退房、上车/下车），少一轮往返。
 */
export function combinedClarifyingQuestion(locale: AppLocale, first: string, second: string): string {
  const label = (slot: string) => CONFLICT_SLOT_LABELS[slot]?.[locale] ?? slot;
  const templates: Record<AppLocale, string> = {
    'zh-CN': '请告诉我' + label(first) + '和' + label(second) + '，我一次查好。',
    'ru-RU': 'Укажите ' + label(first) + ' и ' + label(second) + ' — проверю сразу.',
    'kk-KZ': label(first) + ' мен ' + label(second) + ' айтыңыз, бірден тексеремін.',
  };
  return templates[locale];
}

/**
 * §7.5：必填字段确实拿不到时，给两个明确选项，而不是直接甩人工。
 */
export function clarificationOptions(locale: AppLocale, slot: string): string {
  const label = (CONFLICT_SLOT_LABELS[slot]?.[locale] ?? slot);
  const templates: Record<AppLocale, string> = {
    'zh-CN':
      '这样吧，两个办法选一个：① 直接告诉我' + label + '，我按你说的查；② 到页面上自己填，我把入口放在下面。',
    'ru-RU':
      'Давайте так: ① напишите ' + label + ', и я подберу; ② или заполните на странице — ссылка ниже.',
    'kk-KZ':
      'Екі жолдың бірін таңдаңыз: ① ' + label + '-ін айтыңыз, мен іздеймін; ② немесе бетте өзіңіз толтырыңыз — сілтеме төменде.',
  };
  return templates[locale];
}

export function clarifyingQuestion(locale: AppLocale, slot: string): string {
  const entry = QUESTIONS[slot];
  if (entry) return entry[locale];
  const generic: Record<AppLocale, string> = {
    'zh-CN': '请补充必要信息：' + slot,
    'ru-RU': 'Уточните, пожалуйста: ' + slot,
    'kk-KZ': 'Нақтылаңыз: ' + slot,
  };
  return generic[locale];
}
