/**
 * @ktt/domain-conversation / domain / preferences —— 偏好形容词抽取（v1.0.21）。
 *
 * 背景（实测缺陷）：LLM 会把「性价比高」「干净」「安静」这类**偏好形容词**塞进 query 槽位，
 * 而 query 在 find_hotel / find_food / find_leisure 是「商户名字面匹配」的硬条件
 * （ILIKE '%query%'），于是必然 0 候选。
 *
 * 本模块做两件事：
 *  1. 把这些词从 query 里**剥离**（remainder 仍是可能的店名，如「无相居性价比高」→「无相居」）；
 *  2. 把能落到真实数据字段上的偏好转成结构化信号 —— 目前只有价格带（budget / premium），
 *     对应 merchants.price_band；其余偏好（干净/安静/近）只剥离、不排序，
 *     因为库里没有对应事实字段，绝不据此伪造顺序或结论。
 *
 * 确定性：纯字符串词表匹配，不调用 LLM、不联网；同义词按长度降序匹配，避免短词吃掉长词。
 */

export type PricePreference = 'budget' | 'premium';

export interface PreferenceExtraction {
  /** 命中的价格带偏好；null 表示未命中或不适用。 */
  priceBand: PricePreference | null;
  /** 命中的词（原始写法），用于文案回显与埋点。 */
  matched: string[];
  /** 剥离偏好词后的剩余文本（可能是真实店名，也可能为空）。 */
  remainder: string;
}

/** 价格带偏好词表（zh-CN / ru-RU / kk-KZ + 常见拉丁写法）。 */
const BUDGET_TERMS: readonly string[] = [
  '性价比最高', '性价比高', '性价比', '最便宜', '便宜', '实惠', '划算', '省钱', '经济型', '经济', '低价', '不贵',
  'подекшевле', 'подешевле', 'недорог', 'дешев', 'эконом',
  'арзан', 'үнемді', 'тиімді',
];

const PREMIUM_TERMS: readonly string[] = [
  '高档', '高端', '豪华', '奢华', '精品', '品质高', '高级',
  'люкс', 'премиум', 'дорог',
  'сәнді', 'жоғары сапалы', 'премиум',
];

/**
 * 只剥离、不参与排序的偏好词（库里没有对应事实字段，不能据此改变顺序）。
 * 保留这份清单本身是必要的：剥离后 query 才不会退化成「按这些词匹配店名」。
 */
const STRIP_ONLY_TERMS: readonly string[] = [
  '干净', '卫生', '安静', '舒适', '方便', '离关口近', '近一点', '近些',
  'чист', 'тих', 'удобн', 'рядом',
  'таза', 'тыныш', 'ыңғайлы', 'жақын',
];

/**
 * 剥离后仍会残留的「非店名成分」，必须一并清掉，否则 query 会退化成
 * 「的宾馆」这种必然 0 命中的字面模式：
 *  - 结构助词：的 / 地 / 得
 *  - 类目通名：宾馆 / 酒店 / 餐厅 / 商户 …（用户说「性价比高的宾馆」时它只是品类，不是店名）
 * 长词优先匹配，避免「宾馆」先被「店」拆掉。
 */
const STRUCTURAL_PARTICLES: readonly string[] = ['的', '地', '得'];

const GENERIC_NOUNS: readonly string[] = [
  '宾馆', '酒店', '住宿', '旅馆', '民宿', '饭店', '餐厅', '饭馆', '馆子', '餐馆', '商户', '商家', '店铺', '店',
  'гостиница', 'отел', 'ресторан', 'кафе', 'магазин',
  'қонақүй', 'мейрамхана', 'дүкен',
];

function allTerms(): Array<{ term: string; priceBand: PricePreference | null }> {
  const list: Array<{ term: string; priceBand: PricePreference | null }> = [];
  for (const term of BUDGET_TERMS) list.push({ term, priceBand: 'budget' });
  for (const term of PREMIUM_TERMS) list.push({ term, priceBand: 'premium' });
  for (const term of STRIP_ONLY_TERMS) list.push({ term, priceBand: null });
  // 长度降序：先匹配「性价比最高」再匹配「性价比」。
  return list.sort((left, right) => right.term.length - left.term.length);
}

const TERMS = allTerms();

/**
 * 从一段文本里剥离偏好形容词，并给出价格带偏好。
 * 大小写不敏感；剥离后压缩多余空白与首尾标点。
 */
export function extractPreferences(input: unknown): PreferenceExtraction {
  if (typeof input !== 'string' || input.trim().length === 0) {
    return { priceBand: null, matched: [], remainder: '' };
  }
  let text = input;
  let priceBand: PricePreference | null = null;
  const matched: string[] = [];

  for (const entry of TERMS) {
    const lowerText = text.toLowerCase();
    const lowerTerm = entry.term.toLowerCase();
    if (!lowerText.includes(lowerTerm)) continue;
    matched.push(entry.term);
    // budget 与 premium 同时出现时以预算优先（用户更常在预算约束下说话）。
    if (priceBand === null && entry.priceBand !== null) priceBand = entry.priceBand;
    text = text.split(new RegExp(entry.term, 'gi')).join(' ');
  }

  // 二次剥离：类目通名（长词优先）→ 结构助词。两者都不是店名，留着会制造「必然 0 命中」的假过滤。
  const generics = [...GENERIC_NOUNS].sort((left, right) => right.length - left.length);
  for (const noun of generics) {
    text = text.split(new RegExp(noun, 'gi')).join(' ');
  }
  for (const particle of STRUCTURAL_PARTICLES) {
    text = text.split(particle).join(' ');
  }

  const remainder = text
    .replace(/[，,。.、;；:：!！?？\s]+/g, ' ')
    .replace(/^\s+|\s+$/g, '');

  return { priceBand, matched, remainder };
}

/** 仅测试使用：词表快照（防止无意扩大匹配面）。 */
export function preferenceTermSnapshot(): { budget: number; premium: number; stripOnly: number } {
  return { budget: BUDGET_TERMS.length, premium: PREMIUM_TERMS.length, stripOnly: STRIP_ONLY_TERMS.length };
}
