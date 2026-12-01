/**
 * @ktt/domain-conversation / domain / fallback —— 模型不可用/输出非法时的降级链路（§4.4 / §8 / §10.9）。
 *
 * 降级顺序：关键词规则分类 → 快捷短语 → 人工/结构化表单。
 * 关键词表覆盖 zh-CN / ru-RU / kk-KZ 三语；命中即给出确定性意图（非模型生成）。
 */
import type { Intent, RefinementInstruction, SafetyLevel } from './intents.ts';
import type { AppLocale } from '../ports/index.ts';

export interface KeywordRule {
  intent: Intent;
  /** 按 rule 顺序匹配；先出现的规则优先（book_hotel 必须排在 find_hotel 之前）。 */
  keywords: readonly string[];
}

export const KEYWORD_RULES: readonly KeywordRule[] = [
  // Task 33：非业务意图规则（先于业务关键词，避免「谢谢，帮我找酒店」被误判为纯 social 以外的歧义）。
  { intent: 'social', keywords: ['你好', '您好', '谢谢', '感谢', '再见', '拜拜', '在吗', '早上好', '晚上好', 'привет', 'здравств', 'спасибо', 'пока', 'сәлем', 'рақмет', 'сау бол'] },
  { intent: 'capability_help', keywords: ['你能做什么', '能帮我做什么', '有什么推荐', '怎么用', '有哪些功能', '能干什么', 'что умеешь', 'что ты можешь', 'как пользоваться', 'не істей аласың', 'не білесің'] },
  { intent: 'unsupported_topic', keywords: ['天气', '股票', '汇率', '新闻', '政治', 'погода', 'курс валют', 'новост', 'саясат', 'ауа райы', 'жаңалық'] },
  { intent: 'human_help', keywords: ['人工', '客服', '转人工', '投诉', 'оператор', 'поддержк', 'помощ', 'человек', 'қолдау', 'адам'] },
  { intent: 'track_order', keywords: ['订单', '物流', '到哪了', '进度', '发货', 'заказ', 'доставк', 'трек', 'тапсырыс', 'жеткізу'] },
  { intent: 'book_hotel', keywords: ['预订', '订房', '订酒店', '预定', 'заброниров', 'бронь', 'бронда'] },
  { intent: 'find_hotel', keywords: ['酒店', '宾馆', '住宿', '旅馆', '标间', '有空房', 'отел', 'гостиниц', 'номер', 'қонақүй', 'бөлме'] },
  { intent: 'find_food', keywords: ['吃饭', '餐馆', '餐厅', '美食', '清真餐厅', '抓饭', '烤肉', 'ресторан', 'поест', 'еда', 'мейрамхана', 'тамақ'] },
  { intent: 'find_leisure', keywords: ['休闲', '按摩', '洗浴', '娱乐', '景点', 'отдых', 'развлечен', 'массаж', 'сауна', 'демалыс', 'ойын'] },
  { intent: 'call_merchant', keywords: ['打电话', '电话', '联系商家', 'позвони', 'телефон', 'звон', 'қоңырау'] },
  { intent: 'navigate_merchant', keywords: ['导航', '怎么走', '路线', '在哪', '地图', 'навигац', 'маршрут', 'адрес', 'навигация', 'бағыт', 'мекенжай'] },
  { intent: 'translate_short_text', keywords: ['翻译', '怎么说', '翻成', 'переведи', 'перевод', 'аудар'] },
  { intent: 'search_product', keywords: ['代搜', '帮我找', '配件', '零件', '商品', '多少钱', 'найти', 'купить', 'запчаст', 'цена', 'тауар', 'бөлшек', 'баға'] },
];

/** 敏感信息关键词：命中即判定 sensitive → 不发送模型、直接人工/表单降级。 */
export const SENSITIVE_KEYWORDS: readonly string[] = [
  '身份证',
  '银行卡',
  '护照号',
  '验证码',
  '卡号',
  'паспорт',
  'карта номер',
];

export interface RuleClassification {
  intent: Intent | null;
  confidence: number;
  matched: string[];
  safety: SafetyLevel;
}

/** 规则分类：命中规则 → 0.9；无命中 → confidence 0（调用方转快捷短语/人工）。 */
export function ruleClassify(input: { text: string; locale: AppLocale; safety?: SafetyLevel }): RuleClassification {
  const haystack = input.text.toLowerCase();
  const safety = input.safety ?? detectSensitive(input.text);
  if (safety !== 'ok') return { intent: null, confidence: 0, matched: [], safety };
  for (const rule of KEYWORD_RULES) {
    const matched = rule.keywords.filter((keyword) => haystack.includes(keyword.toLowerCase()));
    if (matched.length > 0) {
      return { intent: rule.intent, confidence: 0.9, matched, safety: 'ok' };
    }
  }
  return { intent: null, confidence: 0, matched: [], safety: 'ok' };
}

export function detectSensitive(text: string): SafetyLevel {
  const haystack = text.toLowerCase();
  for (const keyword of SENSITIVE_KEYWORDS) {
    if (haystack.includes(keyword.toLowerCase())) return 'sensitive';
  }
  return 'ok';
}

export interface Shortcut {
  intent: Intent;
  label: string;
}

/** 快捷短语（§8 / §10.9：语音不达标终端显示文本快捷短语）。 */
export const SHORTCUTS: Record<AppLocale, readonly Shortcut[]> = {
  'zh-CN': [
    { intent: 'find_hotel', label: '找宾馆' },
    { intent: 'find_food', label: '找餐厅' },
    { intent: 'find_leisure', label: '找休闲' },
    { intent: 'search_product', label: '代搜商品' },
    { intent: 'track_order', label: '我的订单' },
    { intent: 'human_help', label: '人工客服' },
  ],
  'ru-RU': [
    { intent: 'find_hotel', label: 'Найти отель' },
    { intent: 'find_food', label: 'Найти ресторан' },
    { intent: 'find_leisure', label: 'Отдых' },
    { intent: 'search_product', label: 'Поиск товара' },
    { intent: 'track_order', label: 'Мой заказ' },
    { intent: 'human_help', label: 'Оператор' },
  ],
  'kk-KZ': [
    { intent: 'find_hotel', label: 'Қонақүй іздеу' },
    { intent: 'find_food', label: 'Мейрамхана іздеу' },
    { intent: 'find_leisure', label: 'Демалыс' },
    { intent: 'search_product', label: 'Тауар іздеу' },
    { intent: 'track_order', label: 'Менің тапсырысым' },
    { intent: 'human_help', label: 'Оператор' },
  ],
};

/**
 * 规则槽位提取：模型不可用时也要能继续服务（§10.9「关闭 DeepSeek 后规则/表单降级可完成核心服务」）。
 * 只提取文本中明确出现的事实，绝不编造。
 */
export function extractRuleSlots(
  intent: Intent,
  text: string,
): Record<string, string | number | boolean | null> {
  const slots: Record<string, string | number | boolean | null> = {};
  if (intent === 'find_hotel' || intent === 'book_hotel') {
    const dates = text.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
    const first = dates[0];
    const second = dates[1];
    if (first) slots.checkIn = first;
    if (second) slots.checkOut = second;
    const rooms = /(\d+)\s*(?:间|room|номер|бөлме)/.exec(text);
    if (intent === 'book_hotel') {
      slots.roomCount = rooms && rooms[1] ? Number(rooms[1]) : 1;
    } else if (rooms && rooms[1]) {
      slots.roomCount = Number(rooms[1]);
    }
  }
  if (intent === 'track_order') {
    const order = /([A-Za-z0-9]{8,})/.exec(text);
    if (order && order[1]) slots.orderNo = order[1];
  }
  if (intent === 'search_product') slots.query = text;
  if (intent === 'translate_short_text') slots.text = text;
  if (intent === 'call_merchant' || intent === 'navigate_merchant') slots.merchantRef = text;
  return slots;
}

export function shortcutsFor(locale: AppLocale): Shortcut[] {
  const list = SHORTCUTS[locale] ?? SHORTCUTS['zh-CN'];
  return list.map((entry) => ({ ...entry }));
}

/**
 * Task 33：无模型时对「便宜点 / 近一点 / 换一家」的确定性识别。
 * 只返回受控方向，不读取任何业务事实；实际排序/裁剪由 present.applyRefinement 在快照内完成。
 */
export function detectRefinementInstruction(text: string): RefinementInstruction | null {
  const haystack = text.toLowerCase();
  const has = (words: readonly string[]): boolean => words.some((word) => haystack.includes(word));
  const excludeChoiceIds: string[] = [];
  if (has(['换一家', '换一个', '换一家吧', '再看看', '其他的', '别的', 'другой', 'другое', 'ещё', 'басқа'])) {
    return { operation: 'exclude_shown', priceDirection: null, distanceDirection: null, excludeChoiceIds };
  }
  if (has(['便宜', '价格低', '低价', '划算', 'дешев', 'арзан'])) {
    return { operation: 'filter', priceDirection: 'lower', distanceDirection: null, excludeChoiceIds };
  }
  if (has(['近一点', '近点', '更近', '附近', '距离近', 'ближе', 'жақын'])) {
    return { operation: 'filter', priceDirection: null, distanceDirection: 'nearer', excludeChoiceIds };
  }
  return null;
}
