/**
 * @ktt/domain-conversation / domain / merchant-search-semantics —— 商户搜索统一语义契约。
 *
 * 依据：docs/OPENCLAW_AI_NATIVE_MERCHANT_SEARCH_IMPLEMENTATION_TASK.md §4 / §5 / §8 Phase 1。
 *
 * 解决的结构性问题：find_hotel / find_food / find_leisure 过去共用 Optional 的 query
 * 槽位表示「商户名称」，导致「三床房」「川菜」「牛肉面」「肩颈按摩」被当成店名做 ILIKE。
 *
 * 本模块只做**受控语义归一**，不做任何事实判断：
 *  - 词表命中的是「用户想找哪类东西」，不是「哪家真的有」；
 *  - 是否真有房型/菜品/服务，仍必须由数据库证据证明（Phase 2 的 MatchEvidence）。
 *
 * 纯函数、无 IO、无 process.env；开关由调用方决定是否启用。
 */
import { LEISURE_KINDS } from './leisure-kinds.ts';
// 复用 ports 里既有的 PriceBand，避免 index 双重导出（TS2308）。
import type { PriceBand } from '../ports/index.ts';

export type MerchantDomain = 'hotel' | 'restaurant' | 'leisure';
export type MatchSource = 'merchant_name' | 'category' | 'offering' | 'attribute';

export interface OfferingTerm {
  text: string;
  normalizedCode?: string;
}

export interface MerchantHardFilters {
  areaCode?: string;
  halal?: boolean;
  openNow?: boolean;
  language?: 'zh' | 'ru' | 'kk';
  parkingTag?: string;
  partySize?: number;
  privateRoom?: boolean;
  priceMaxFen?: number;
}

export interface MerchantPreferences {
  priceBand?: PriceBand;
  nearby?: boolean;
}

export interface MerchantSearchSemantics {
  domain: MerchantDomain;
  /** 只有明确指名商户时才写入。 */
  merchantName?: string;
  /** 受控品类/菜系代码，不存模型原始自由文本。 */
  categoryCodes: string[];
  /** 用户要找的房型/菜品/服务项目；保留原文，可选归一代码。 */
  offeringTerms: OfferingTerm[];
  hardFilters: MerchantHardFilters;
  preferences: MerchantPreferences;
}

export interface HotelRoomRequirements {
  roomTypeName?: string;
  roomTypeCode?: string;
  bedType?: 'single' | 'twin' | 'double' | 'family';
  bedCount?: number;
  capacityMin?: number;
  roomCount?: number;
  checkIn?: string;
  checkOut?: string;
}

export interface HotelSearchSemantics extends MerchantSearchSemantics {
  domain: 'hotel';
  roomRequirements: HotelRoomRequirements;
}

export interface RestaurantSearchSemantics extends MerchantSearchSemantics {
  domain: 'restaurant';
  cuisineCodes: string[];
  dishTerms: string[];
}

export interface LeisureSearchSemantics extends MerchantSearchSemantics {
  domain: 'leisure';
  kindCodes: string[];
  serviceTerms: string[];
}

export type DomainSearchSemantics =
  | HotelSearchSemantics
  | RestaurantSearchSemantics
  | LeisureSearchSemantics;

export interface MerchantSearchRouteInput {
  domain: MerchantDomain;
  /** 模型给出的名称/关键词候选（可为空）。entity 路由只在这个短语上进行。 */
  term?: string | null;
  /** 用户原话；属性条件（清真、人数、包间、停车、语言）从这里扫描。 */
  text?: string | null;
}

export interface MerchantSearchRoute {
  semantics: DomainSearchSemantics;
  /** 槽位投影（键名与 slots.ts 的 OPTIONAL_SLOTS 一致）。 */
  slots: Record<string, string | number | boolean>;
  /** 原 term 是否已被完整解释（是则调用方应删除 query，避免再当店名硬匹配）。 */
  consumedTerm: boolean;
}

// ── 菜系受控词表（首版覆盖现有真实供给，§4.3）────────────────────────────
export const CUISINE_CODES = [
  'xinjiang',
  'kazakh',
  'russian',
  'sichuan',
  'noodle',
  'barbecue',
  'hotpot',
  'local',
] as const;

export type CuisineCode = (typeof CUISINE_CODES)[number];

interface CuisineDefinition {
  code: CuisineCode;
  synonyms: Record<'zh-CN' | 'ru-RU' | 'kk-KZ', readonly string[]>;
}

export const CUISINES: readonly CuisineDefinition[] = [
  {
    code: 'xinjiang',
    synonyms: {
      'zh-CN': ['新疆菜', '新疆饭', '新疆餐厅', '新疆'],
      'ru-RU': ['уйгурская кухня', 'уйгурская'],
      'kk-KZ': ['ұйғыр асханасы', 'ұйғыр'],
    },
  },
  {
    code: 'kazakh',
    synonyms: {
      'zh-CN': ['哈萨克菜', '哈餐', '哈萨克餐'],
      'ru-RU': ['казахская кухня', 'казахская'],
      'kk-KZ': ['қазақ асханасы', 'қазақы'],
    },
  },
  {
    code: 'russian',
    synonyms: {
      'zh-CN': ['俄餐', '俄罗斯菜', '俄式'],
      'ru-RU': ['русская кухня', 'русская'],
      'kk-KZ': ['орыс асханасы', 'орыс'],
    },
  },
  {
    code: 'sichuan',
    synonyms: {
      'zh-CN': ['川菜', '四川菜', '川味'],
      'ru-RU': ['сычуаньская кухня', 'сычуань'],
      'kk-KZ': ['сычуань асханасы', 'сычуань'],
    },
  },
  {
    code: 'noodle',
    synonyms: {
      'zh-CN': ['面条', '拉面', '面食', '面馆'],
      'ru-RU': ['лапша', 'лапшичная'],
      'kk-KZ': ['кеспе', 'кеспехана'],
    },
  },
  {
    code: 'barbecue',
    synonyms: {
      'zh-CN': ['烧烤', '烤肉', '烤串'],
      'ru-RU': ['шашлык', 'барбекю', 'гриль'],
      'kk-KZ': ['барбекю', 'қуырылған ет'],
    },
  },
  {
    code: 'hotpot',
    synonyms: {
      'zh-CN': ['火锅', '涮锅'],
      'ru-RU': ['хого', 'китайский самовар'],
      'kk-KZ': ['хого'],
    },
  },
  {
    code: 'local',
    synonyms: {
      'zh-CN': ['本地菜', '地方菜', '家常菜'],
      'ru-RU': ['местная кухня', 'домашняя кухня'],
      'kk-KZ': ['жергілікті асхана', 'үй асханасы'],
    },
  },
];

/**
 * 菜系代码 → 商户类目树前缀（真实字典见 202610271300_merchant_library_v2.sql）。
 * 只映射**确有对应类目**的菜系；其余走 feature_tags 受控标签，绝不硬凑。
 */
export const CUISINE_CATEGORY_CODES: Record<CuisineCode, readonly string[]> = {
  sichuan: ['food.restaurant.sichuan', 'food.hotpot.sichuan'],
  hotpot: ['food.hotpot'],
  barbecue: ['food.bbq'],
  noodle: ['food.noodles'],
  xinjiang: ['food.xinjiang'],
  kazakh: [],
  russian: [],
  local: ['food.restaurant'],
};

/** 菜品词表：命中即按「项目」检索，而不是店名（§4.3）。 */
export const DISH_TERMS: readonly string[] = [
  '牛肉面',
  '拉条子',
  '拌面',
  '炒面',
  '汤面',
  '抓饭',
  '手抓饭',
  '大盘鸡',
  '烤包子',
  '烤串',
  '羊肉串',
  '馕',
  '包子',
  '饺子',
  '馄饨',
  '奶茶',
  '马肠',
  '熏马肉',
];

/** 休闲服务项目词表：比品类更具体，命中按 offering 检索（§4.4）。 */
export const LEISURE_SERVICE_TERMS: readonly string[] = [
  '肩颈按摩',
  '颈椎按摩',
  '足部护理',
  '采耳',
  '拔罐',
  '刮痧',
  '艾灸',
  '精油推背',
  '泰式按摩',
];

// ── 属性词表 ────────────────────────────────────────────────────────────
const HALAL_MARKERS = ['清真', 'халяль', 'халал', 'halal'];
const PRIVATE_ROOM_MARKERS = ['包间', '包厢', '雅间', '单间', 'vip', 'отдельный кабинет', 'жеке бөлме'];
const LARGE_TRUCK_MARKERS = ['大车', '大货车', '卡车', '挂车', '货车', 'фура', 'грузовик', 'жүк көлігі'];
const PARKING_MARKERS = ['停车', '车位', 'парковка', 'тұрақ'];
const OPEN_NOW_MARKERS = ['现在营业', '正在营业', '还开着', '营业中', 'открыто', 'ашық'];
const NEARBY_MARKERS = ['附近', '近一点', '近点', '周边', 'рядом', 'жақын'];

const CN_DIGITS: Record<string, number> = {
  一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

/** 俄语/哈萨克语数词（含常见变格：тремя/двумя 等）。 */
const FOREIGN_NUMERALS: Record<string, number> = {
  один: 1, одна: 1, одного: 1, одним: 1,
  два: 2, две: 2, двух: 2, двумя: 2,
  три: 3, трех: 3, трёх: 3, тремя: 3,
  четыре: 4, четырех: 4, четырёх: 4, четырьмя: 4,
  пять: 5, пяти: 5, пятью: 5,
  шесть: 6, шести: 6, семью: 7, семь: 7, семи: 7,
  восемь: 8, восьми: 8,
  бір: 1, екі: 2, үш: 3, төрт: 4, бес: 5, алты: 6, жеті: 7, сегіз: 8, тоғыз: 9, он: 10,
};

/** 解析 1–99 的中文/阿拉伯计数（够用即可，不做通用中文数字解析）。 */
export function parseCountToken(token: string): number | null {
  const trimmed = token.trim();
  if (/^\d+$/.test(trimmed)) {
    const value = Number(trimmed);
    return Number.isFinite(value) && value > 0 && value <= 99 ? value : null;
  }
  const foreign = FOREIGN_NUMERALS[trimmed.toLowerCase()];
  if (foreign !== undefined) return foreign;
  if (trimmed === '十') return 10;
  if (trimmed.length === 1) return CN_DIGITS[trimmed] ?? null;
  if (trimmed.length === 2 && trimmed[0] === '十') {
    const unit = CN_DIGITS[trimmed[1]!];
    return unit === undefined ? null : 10 + unit;
  }
  if (trimmed.length === 2 && trimmed[1] === '十') {
    const tens = CN_DIGITS[trimmed[0]!];
    return tens === undefined ? null : tens * 10;
  }
  return null;
}

const COUNT_PATTERN = '([0-9]{1,2}|[一两二三四五六七八九十]{1,3})';

/** 三语数词（含俄语变格），用于房型/人数槽位。 */
const MULTI_COUNT_PATTERN =
  '([0-9]{1,2}|[一两二三四五六七八九十]{1,3}|один|одна|одного|два|две|двух|двумя|три|трех|трёх|тремя|четыре|четырех|четырёх|пять|пяти|шесть|шести|семь|семи|восемь|восьми|бір|екі|үш|төрт|бес|алты|жеті|сегіз)';

/** 去掉句首礼貌/请求动词与句尾标点，保留实体短语。 */
export function normalizeSearchTerm(raw: string): string {
  let term = raw.trim();
  term = term.replace(/[。！？，,、.?!]+$/g, '');
  term = term.replace(/^(?:帮我|请|麻烦|我想|想要|我要|想|要|找|找一下|找一找|找家|找一家|找几家|推荐|有没有|来|吃|去)+/i, '');
  term = term.replace(/^(?:一家|几家|家)/, '');
  term = term.trim();
  return term;
}

function stripAll(text: string, needles: readonly string[]): string {
  let out = text;
  for (const needle of needles) {
    if (needle.length === 0) continue;
    out = out.split(needle).join('');
    out = out.split(needle.toLowerCase()).join('');
  }
  return out;
}

/**
 * 俄语/哈萨克语词形变化（лапша → лапшу、сычуаньская → сычуаньскую）用词干匹配；
 * 中文没有词形变化，仍按整词匹配，避免过度匹配。
 */
function aliasMatches(haystack: string, alias: string): boolean {
  const needle = alias.toLowerCase();
  if (haystack.includes(needle)) return true;
  const isCyrillic = /[а-яәғқңөұүһі]/i.test(needle);
  if (!isCyrillic || needle.length < 5) return false;
  // 词干取「去掉最后两个字母」，5 字母词（лапша）也要截到 лапш，否则匹配不到 лапшу。
  const stem = needle.slice(0, Math.max(4, needle.length - 2));
  return haystack.includes(stem);
}

function matchCuisines(term: string): CuisineCode[] {
  const lower = term.toLowerCase();
  const hits: CuisineCode[] = [];
  for (const cuisine of CUISINES) {
    const matched = (['zh-CN', 'ru-RU', 'kk-KZ'] as const).some((locale) =>
      cuisine.synonyms[locale].some((alias) => aliasMatches(lower, alias)),
    );
    if (matched) hits.push(cuisine.code);
  }
  return hits;
}

function matchDishes(term: string): string[] {
  return DISH_TERMS.filter((dish) => term.includes(dish));
}

function matchServices(term: string): string[] {
  return LEISURE_SERVICE_TERMS.filter((service) => term.includes(service));
}

function matchLeisureKinds(term: string): string[] {
  const lower = term.replace(/\s+/g, '').toLowerCase();
  const codes: string[] = [];
  for (const kind of LEISURE_KINDS) {
    const hit = (['zh-CN', 'ru-RU', 'kk-KZ'] as const).some((locale) =>
      kind.synonyms[locale].some((alias) => lower.includes(alias.replace(/\s+/g, '').toLowerCase())),
    );
    if (hit && !codes.includes(kind.code)) codes.push(kind.code);
  }
  return codes;
}

/** 属性/连接/语气填充词：判定「是否还剩一个名称」前必须剥离，否则「八个人吃饭要包间」会被误判成店名。 */
const FILLER_TOKENS = [
  '吃饭', '用餐', '就餐', '然后', '还要', '还有', '还能', '可以', '最好', '附近', '周边',
  '要', '想', '去', '来', '打', '玩', '做', '能', '和', '与', '再', '就', '都', '也',
  '的', '地', '得', '了', '吧', '呢', '啊', '吗',
];

/**
 * 俄语/哈萨克语功能词与通用名词。只在**整词边界**上剥离，
 * 避免像 split('с') 那样把店名内部的字母一起删掉。
 */
const FOREIGN_STOPWORDS = [
  'ищу', 'хочу', 'нужен', 'нужна', 'нужно', 'надо', 'мне', 'пожалуйста',
  'кухня', 'кухню', 'кухни', 'асхана', 'асханасы', 'асханасын',
  'номер', 'комната', 'комнату', 'комнат', 'бөлме', 'бөлмесі',
  'человек', 'адам', 'гостей', 'гость',
  'отдельный', 'кабинет', 'жеке', 'керек', 'для', 'на', 'с', 'в', 'и',
  // 菜品描述词：是「吃什么」，不是店名。
  'говядина', 'говядиной', 'говядину', 'мясо', 'мясом', 'баранина', 'бараниной',
  'курица', 'курицей', 'сиыр', 'қой',
];

function stripForeignStopwords(text: string): string {
  let out = text;
  for (const word of FOREIGN_STOPWORDS) {
    const pattern = new RegExp('(^|[^\\p{L}])' + word + '([^\\p{L}]|$)', 'giu');
    out = out.replace(pattern, '$1 $2');
  }
  return out;
}

function stripAttributePhrases(text: string): string {
  let out = text;
  for (const marker of [
    ...HALAL_MARKERS,
    ...PRIVATE_ROOM_MARKERS,
    ...LARGE_TRUCK_MARKERS,
    ...PARKING_MARKERS,
    ...OPEN_NOW_MARKERS,
    ...NEARBY_MARKERS,
  ]) {
    out = out.split(marker).join('');
    out = out.split(marker.toLowerCase()).join('');
  }
  out = out.replace(new RegExp(COUNT_PATTERN + '\\s*个?人', 'g'), '');
  return out;
}

function stripFillers(text: string): string {
  let out = stripForeignStopwords(text);
  out = out.replace(/[\s，,。、；;：:！!？?（）()「」"'“”]/g, '');
  for (const token of FILLER_TOKENS) out = out.split(token).join('');
  return out;
}

/** 剩余文本是否仍像一个有意义的名称。 */
function isMeaningfulName(remainder: string): boolean {
  const cleaned = stripFillers(stripAttributePhrases(remainder));
  if (cleaned.length < 2) return false;
  // 俄/哈语残留的 1–3 字母词尾（如「ті」）不是名称。
  if (/^[а-яәғқңөұүһі]{1,3}$/i.test(cleaned)) return false;
  return true;
}

function scanAttributes(text: string, domain: MerchantDomain): Record<string, string | number | boolean> {
  const lower = text.toLowerCase();
  const slots: Record<string, string | number | boolean> = {};
  if (!text) return slots;
  if (HALAL_MARKERS.some((marker) => lower.includes(marker.toLowerCase()))) slots.halal = true;
  if (domain !== 'hotel' && PRIVATE_ROOM_MARKERS.some((marker) => lower.includes(marker.toLowerCase()))) {
    slots.privateRoom = true;
  }
  if (domain !== 'hotel') {
    const party =
      new RegExp(COUNT_PATTERN + '\\s*个?人').exec(text) ??
      new RegExp(MULTI_COUNT_PATTERN + '\\s*(?:человек|адам|гост\\S*)', 'i').exec(text);
    if (party) {
      const count = parseCountToken(party[1] ?? '');
      // 「三个人住的房」是住宿容量，不是餐厅人数。
      if (count !== null && !/住|入住|的房间|的房/.test(text.slice(party.index, party.index + 12))) {
        slots.partySize = count;
      }
    }
  }
  if (LARGE_TRUCK_MARKERS.some((marker) => lower.includes(marker.toLowerCase()))) {
    slots.parkingTag = 'large_truck';
  } else if (PARKING_MARKERS.some((marker) => lower.includes(marker.toLowerCase()))) {
    slots.parkingTag = 'parking';
  }
  if (OPEN_NOW_MARKERS.some((marker) => lower.includes(marker.toLowerCase()))) slots.openNow = true;
  if (NEARBY_MARKERS.some((marker) => lower.includes(marker.toLowerCase()))) slots.nearby = true;
  return slots;
}

function routeHotel(
  term: string,
  semantics: HotelSearchSemantics,
  slots: Record<string, string | number | boolean>,
): boolean {
  let remainder = term;
  let consumed = false;

  // 顺序很重要：先床型/床数，再房间数。哈语「үш төсекті бөлме」同时含数词与「бөлме」，
  // 若先读房间数会把「三床」误读成「三间」。
  const bedTypeMatch = /(双床|大床|单人床|家庭床|亲子床)/.exec(term);
  if (bedTypeMatch) {
    const map: Record<string, HotelRoomRequirements['bedType']> = {
      单人床: 'single',
      双床: 'twin',
      大床: 'double',
      家庭床: 'family',
      亲子床: 'family',
    };
    const bedType = map[bedTypeMatch[1]!];
    if (bedType) {
      semantics.roomRequirements.bedType = bedType;
      slots.bedType = bedType;
      remainder = remainder.replace(bedTypeMatch[0], '');
      consumed = true;
    }
  }

  if (!slotHasBedType(slots)) {
    // 床数：中文「三床(房)」、俄语「три кровати」、哈语「үш төсек」。
    const bedCount = new RegExp(MULTI_COUNT_PATTERN + '\\s*(?:张)?\\s*(?:床|төсек|кроват)', 'i').exec(term);
    if (bedCount) {
      const count = parseCountToken(bedCount[1] ?? '');
      if (count !== null && count >= 1 && count <= 8) {
        semantics.roomRequirements.bedCount = count;
        slots.bedCount = count;
        remainder = remainder.replace(bedCount[0], '');
        consumed = true;
      }
    }
  }

  // 房间数：必须在床数之后读，避免「三床」被当成「三间」。
  const roomCount = new RegExp(MULTI_COUNT_PATTERN + '\\s*(?:间|个房间|комнат\\S*|бөлме)', 'i').exec(remainder);
  if (roomCount) {
    const count = parseCountToken(roomCount[1] ?? '');
    if (count !== null) {
      semantics.roomRequirements.roomCount = count;
      slots.roomCount = count;
      remainder = remainder.replace(roomCount[0], '');
      consumed = true;
    }
  }

  // 可住人数：「三个人住 / на восемь человек / сегіз адам」。
  const capacity =
    new RegExp(COUNT_PATTERN + '\\s*个?人\\s*(?:住|入住|睡)').exec(term) ??
    new RegExp(MULTI_COUNT_PATTERN + '\\s*(?:человек|адам|гост\\S*)', 'i').exec(term);
  if (capacity) {
    const count = parseCountToken(capacity[1] ?? '');
    if (count !== null) {
      semantics.roomRequirements.capacityMin = count;
      slots.capacityMin = count;
      slots.guestCount = count;
      remainder = remainder.replace(capacity[0], '');
      consumed = true;
    }
  }

  const roomTypeNames = ['家庭房', '标准间', '标间', '套房', '亲子房', '大床房', '双床房', '三人间'];
  const roomType = roomTypeNames.find((name) => term.includes(name));
  if (roomType) {
    semantics.roomRequirements.roomTypeName = roomType;
    slots.roomTypeName = roomType;
    remainder = remainder.replace(roomType, '');
    consumed = true;
  }

  return finishName(remainder, term, semantics, slots, consumed);
}

function slotHasBedType(slots: Record<string, string | number | boolean>): boolean {
  return typeof slots.bedType === 'string';
}

function routeRestaurant(
  term: string,
  semantics: RestaurantSearchSemantics,
  slots: Record<string, string | number | boolean>,
): boolean {
  let remainder = term;
  let consumed = false;

  const cuisines = matchCuisines(term);
  if (cuisines.length > 0) {
    semantics.cuisineCodes.push(...cuisines);
    semantics.categoryCodes.push(...cuisines);
    for (const code of cuisines) {
      const definition = CUISINES.find((item) => item.code === code);
      if (!definition) continue;
      // 中文别名直接剥离；俄/哈别名留给下面的词干规则处理（整词形变化）。
      remainder = stripAll(remainder, [...definition.synonyms['zh-CN']]);
      // 词形变化：先按词干整词剥离（сычуаньс\\S* 吃掉 сычуаньскую、лапш\\S* 吃掉 лапшу），
      // 再做精确剥离；顺序反了会留下「ьскую」这种残片被误判成店名。
      for (const alias of [...definition.synonyms['ru-RU'], ...definition.synonyms['kk-KZ']]) {
        if (!/[а-яәғқңөұүһі]/i.test(alias) || alias.length < 4) continue;
        const stem = alias.slice(0, Math.max(4, alias.length - 2));
        remainder = remainder.replace(new RegExp(stem + '\\S*', 'giu'), '');
      }
    }
    slots.cuisineCodes = cuisines.join('、');
    if (cuisines.length === 1) slots.cuisine = cuisines[0]!;
    // 下推用：有类目树的走 categoryCodes，没有的走 feature_tags 受控标签。
    const categoryCodes = cuisines.flatMap((code) => CUISINE_CATEGORY_CODES[code] ?? []);
    const tagCodes = cuisines.filter((code) => (CUISINE_CATEGORY_CODES[code] ?? []).length === 0);
    if (categoryCodes.length > 0) slots.categoryCodes = categoryCodes.join('、');
    if (tagCodes.length > 0) slots.featureTagsAny = tagCodes.join('、');
    consumed = true;
  }

  const dishes = matchDishes(term);
  if (dishes.length > 0) {
    for (const dish of dishes) {
      semantics.offeringTerms.push({ text: dish });
      semantics.dishTerms.push(dish);
      remainder = remainder.replace(dish, '');
    }
    slots.offeringTerms = semantics.dishTerms.join('、');
    consumed = true;
  }

  return finishName(remainder, term, semantics, slots, consumed);
}

function routeLeisure(
  term: string,
  semantics: LeisureSearchSemantics,
  slots: Record<string, string | number | boolean>,
): boolean {
  let remainder = term;
  let consumed = false;

  const services = matchServices(term);
  if (services.length > 0) {
    for (const service of services) {
      semantics.offeringTerms.push({ text: service });
      semantics.serviceTerms.push(service);
      remainder = remainder.replace(service, '');
    }
    slots.offeringTerms = semantics.serviceTerms.join('、');
    consumed = true;
  }

  // 服务项目已完整覆盖整句时，不再把它泛化成品类。
  if (semantics.serviceTerms.length > 0 && !isMeaningfulName(remainder)) {
    return finishName(remainder, term, semantics, slots, consumed);
  }

  const kinds = matchLeisureKinds(term);
  if (kinds.length > 0) {
    semantics.kindCodes.push(...kinds);
    semantics.categoryCodes.push(...kinds);
    for (const kind of LEISURE_KINDS) {
      if (!kinds.includes(kind.code)) continue;
      remainder = stripAll(remainder, [
        ...kind.synonyms['zh-CN'],
        ...kind.synonyms['ru-RU'],
        ...kind.synonyms['kk-KZ'],
      ]);
    }
    remainder = remainder.replace(/[和与、,，]|还要|还有|还能|能|再/g, '');
    // 「足疗」包含「按摩」，但 foot_massage 更具体；同时命中时去掉泛化品类。
    const effectiveKinds = kinds.includes('foot_massage') ? kinds.filter((code) => code !== 'massage') : kinds;
    slots.kindCodes = effectiveKinds.join('、');
    // 休闲品类与 merchants.feature_tags 取值一一对应（leisure-kinds.ts 头注释）。
    slots.featureTagsAny = kinds.join('、');
    if (effectiveKinds.length === 1) slots.kind = effectiveKinds[0]!;
    consumed = true;
  }

  return finishName(remainder, term, semantics, slots, consumed);
}

/**
 * 名称优先裁决（§5.1）：实体短语里若还残留修饰成分（如「边境」+「足疗」），
 * 说明用户很可能在说一个**店名**，此时必须保留 merchantName 交由数据库精确匹配，
 * 绝不能因为包含品类词就泛化成整个品类。
 */
function finishName(
  remainder: string,
  originalTerm: string,
  semantics: DomainSearchSemantics,
  slots: Record<string, string | number | boolean>,
  consumed: boolean,
): boolean {
  const leftover = remainder.trim();
  if (originalTerm.length === 0) return consumed;
  if (leftover.length === 0) return consumed;
  if (!isMeaningfulName(leftover)) return consumed;

  semantics.merchantName = originalTerm;
  slots.merchantName = originalTerm;
  // 名称优先：不要把品类当硬过滤，否则「边境足疗」会被泛化成所有足疗店。
  if (semantics.domain === 'leisure') {
    delete slots.kind;
    delete slots.kindCodes;
    semantics.kindCodes.length = 0;
  }
  // 菜系/菜品保留为证据（用户可改口「所有卖牛肉面的店」），由执行器按名称优先裁决。
  return true;
}

/**
 * 纯属性句（如「八个人吃饭，要包间」）没有任何实体短语可归，但条件已被完整解释，
 * 必须标记为 consumed，否则执行器仍会把整句当店名去 ILIKE。
 */
function finalizeRoute(
  route: MerchantSearchRoute,
  term: string,
  attributes: Record<string, string | number | boolean>,
): MerchantSearchRoute {
  if (!route.consumedTerm && Object.keys(attributes).length > 0) {
    if (stripFillers(stripAttributePhrases(term)).length < 2) route.consumedTerm = true;
  }
  return route;
}

export function routeMerchantSearchSemantics(input: MerchantSearchRouteInput): MerchantSearchRoute {
  const rawTerm = (input.term ?? '').trim();
  const term = normalizeSearchTerm(rawTerm);
  const text = (input.text ?? '').trim();

  const attributes = scanAttributes(text.length > 0 ? text : term, input.domain);

  if (input.domain === 'hotel') {
    const semantics: HotelSearchSemantics = {
      domain: 'hotel',
      categoryCodes: [],
      offeringTerms: [],
      hardFilters: {},
      preferences: {},
      roomRequirements: {},
    };
    const slots: Record<string, string | number | boolean> = {};
    const consumed = routeHotel(term, semantics, slots);
    return finalizeRoute({ semantics, slots: { ...attributes, ...slots }, consumedTerm: consumed }, term, attributes);
  }

  if (input.domain === 'restaurant') {
    const semantics: RestaurantSearchSemantics = {
      domain: 'restaurant',
      categoryCodes: [],
      offeringTerms: [],
      hardFilters: {},
      preferences: {},
      cuisineCodes: [],
      dishTerms: [],
    };
    const slots: Record<string, string | number | boolean> = {};
    const consumed = routeRestaurant(term, semantics, slots);
    return finalizeRoute({ semantics, slots: { ...attributes, ...slots }, consumedTerm: consumed }, term, attributes);
  }

  const semantics: LeisureSearchSemantics = {
    domain: 'leisure',
    categoryCodes: [],
    offeringTerms: [],
    hardFilters: {},
    preferences: {},
    kindCodes: [],
    serviceTerms: [],
  };
  const slots: Record<string, string | number | boolean> = {};
  const consumed = routeLeisure(term, semantics, slots);
  return finalizeRoute({ semantics, slots: { ...attributes, ...slots }, consumedTerm: consumed }, term, attributes);
}
