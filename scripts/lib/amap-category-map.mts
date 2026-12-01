/**
 * scripts/lib/amap-category-map.mts —— 高德 typecode/类型名 → 口岸通三级类目
 *
 * 只做「事实归类」，不做任何内容搬运：输入仅用高德返回的 typecode、type、name。
 * 归类优先级：具体关键词 > 高德一级 typecode 兜底。
 */

export interface AmapPoiLike {
  name?: string;
  type?: string;
  typecode?: string;
}

type Rule = { pattern: RegExp; code: string };

/** 按一级 typecode 分组的细化规则（顺序敏感：越具体越靠前）。 */
const RULES: Record<string, Rule[]> = {
  '05': [
    { pattern: /火锅/, code: 'food.hotpot' },
    { pattern: /烧烤|烤肉|串串|烤吧/, code: 'food.bbq' },
    { pattern: /抓饭|手抓饭/, code: 'food.xinjiang.polo' },
    { pattern: /拌面|拉条子/, code: 'food.xinjiang.lagman' },
    { pattern: /新疆|清真|维吾尔/, code: 'food.xinjiang' },
    { pattern: /牛肉面|拉面|面馆|面食|刀削面/, code: 'food.noodles' },
    { pattern: /咖啡|甜品|奶茶|蛋糕|烘焙/, code: 'food.cafe' },
    { pattern: /快餐|汉堡|炸鸡|披萨|小吃/, code: 'food.fastfood' },
    { pattern: /酒吧|酒馆|清吧/, code: 'food.bar' },
    { pattern: /早餐|早点/, code: 'food.breakfast' },
    { pattern: /西餐|俄餐|牛排|意面/, code: 'food.western' },
  ],
  '10': [
    { pattern: /酒店|大酒店|饭店|hotel/i, code: 'lodging.hotel' },
    { pattern: /青年旅舍|青旅|hostel/i, code: 'lodging.hostel' },
    { pattern: /招待所|宾馆|旅社|旅馆/, code: 'lodging.guesthouse' },
    { pattern: /民宿|公寓|客栈/, code: 'lodging.apartment' },
  ],
  '08': [
    { pattern: /垂钓|钓鱼|钓场|钓园|渔场|鱼塘/, code: 'leisure.outdoor.fishing' },
    { pattern: /露营|营地|房车/, code: 'leisure.outdoor.camping' },
    { pattern: /按摩|足疗|足浴|spa|推拿/i, code: 'leisure.massage' },
    { pattern: /洗浴|浴场|桑拿|汗蒸/, code: 'leisure.bath' },
    { pattern: /ktv|歌厅|卡拉ok/i, code: 'leisure.ktv' },
    { pattern: /电影|影城|影院/, code: 'leisure.cinema' },
    { pattern: /健身|游泳|球馆|瑜伽/, code: 'leisure.gym' },
    { pattern: /网吧|网咖|电竞/, code: 'leisure.internet' },
    { pattern: /景点|景区|公园|博物馆|寺|口岸|国门/, code: 'leisure.attraction' },
  ],
  '06': [
    { pattern: /免税/, code: 'retail.dutyfree' },
    { pattern: /超市|便利店|商超/, code: 'retail.supermarket' },
    { pattern: /市场|商贸城|批发|商城/, code: 'retail.market' },
    { pattern: /药店|药房|医药/, code: 'retail.pharmacy' },
  ],
  '07': [
    { pattern: /换汇|货币兑换|外汇|兑换/, code: 'services.exchange' },
    { pattern: /移动|联通|电信|营业厅|通信/, code: 'services.telecom' },
    { pattern: /洗衣|干洗/, code: 'services.laundry' },
    { pattern: /维修|修理|汽修/, code: 'services.repair' },
    { pattern: /快递|物流|货运|托运/, code: 'services.logistics' },
    { pattern: /摄影|照相|冲印/, code: 'services.photo' },
  ],
  '15': [
    { pattern: /停车场|停车库|车位/, code: 'transport.parking' },
    { pattern: /车站|客运|汽车站|火车站|机场/, code: 'transport.station' },
    { pattern: /租车|汽车租赁/, code: 'transport.rental' },
    { pattern: /出租|打车|网约车|taxi/i, code: 'transport.taxi' },
  ],
};

const DEFAULTS: Record<string, string> = {
  '05': 'food.restaurant',
  '10': 'lodging.hotel',
  '08': 'leisure.general',
  '06': 'retail.specialty',
  '07': 'services.general',
  '15': 'transport.general',
};

/** 高德 typecode 前两位 → 我们的三级类目；无法归类返回 null（跳过，不猜）。 */
export function mapAmapCategory(poi: AmapPoiLike): string | null {
  const typecode = String(poi.typecode ?? '');
  const prefix = typecode.slice(0, 2);
  const defaultCode = DEFAULTS[prefix];
  if (!defaultCode) return null;
  const rules = RULES[prefix] ?? [];
  // 先按店名判定（店名最能代表实际业态），店名无命中再看高德类型串 ——
  // 否则 "住宿服务;宾馆酒店" 这类类型串会让「酒店」规则误吞「边城宾馆」。
  const name = poi.name ?? '';
  for (const rule of rules) {
    if (rule.pattern.test(name)) return rule.code;
  }
  const typeHaystack = (poi.type ?? '') + ' ' + typecode;
  for (const rule of rules) {
    if (rule.pattern.test(typeHaystack)) return rule.code;
  }
  return defaultCode;
}

/** 新三级类目 → 旧 merchant_category 枚举（旧代码兼容用）。 */
export function legacyCategoryFor(categoryCode: string): 'hotel' | 'restaurant' | 'leisure' | 'shopping_fulfiller' {
  if (categoryCode.startsWith('lodging.')) return 'hotel';
  if (categoryCode.startsWith('food.')) return 'restaurant';
  if (categoryCode.startsWith('retail.')) return 'shopping_fulfiller';
  // services.* / transport.* 在旧枚举里没有对应项，统一落到 leisure（仅旧查询兼容，
  // 新代码一律读 category_code）。
  return 'leisure';
}
