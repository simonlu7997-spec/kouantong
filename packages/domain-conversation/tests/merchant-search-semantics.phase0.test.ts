/**
 * Phase 0（docs/OPENCLAW_AI_NATIVE_MERCHANT_SEARCH_IMPLEMENTATION_TASK.md §8）：
 * 锁定「房型 / 菜系 / 菜品 / 服务项目 被当成商户名称」的结构性缺陷。
 *
 * Phase 0 时这些用例全部是 it.fails（缺陷登记）；Phase 1 已把统一语义路由接进
 * normalizeSlots，因此这里改为 it —— 任何一条回退都会立刻把套件打红。
 *
 * 判定基准见任务书 §9.1（中文单轮验收用例）。
 */
import { describe, expect, it } from 'vitest';
import { normalizeSlots } from '../src/domain/slots.ts';
import { matchLeisureKindBySynonyms } from '../src/domain/leisure-kinds.ts';

const semantic = { semanticSearch: true } as const;
const findHotel = (text: string) => normalizeSlots('find_hotel', { query: text }, { text, ...semantic });
const findFood = (text: string) => normalizeSlots('find_food', { query: text }, { text, ...semantic });
const findLeisure = (text: string) => normalizeSlots('find_leisure', { query: text }, { text, ...semantic });

describe('Phase 0 —— 酒店：房型/床数/容量不得进入商户名称', () => {
  it('「找三床房」→ bedCount=3，且 query 被清空', () => {
    const slots = findHotel('找三床房');
    expect(slots.query).toBeUndefined();
    expect(slots.bedCount).toBe(3);
  });

  it('「找三间房」→ roomCount=3，不是 bedCount=3', () => {
    const slots = findHotel('找三间房');
    expect(slots.query).toBeUndefined();
    expect(slots.roomCount).toBe(3);
    expect(slots.bedCount).toBeUndefined();
  });

  it('「三个人住的房」→ guestCount=3，不静默当三床房', () => {
    const slots = findHotel('三个人住的房');
    expect(slots.query).toBeUndefined();
    expect(slots.guestCount).toBe(3);
    expect(slots.bedCount).toBeUndefined();
  });
});

describe('Phase 0 —— 餐饮：菜系/菜品不得进入商户名称', () => {
  it('「找川菜」→ cuisineCodes=[sichuan]，不搜店名「川菜」', () => {
    const slots = findFood('找川菜');
    expect(slots.query).toBeUndefined();
    expect(slots.cuisine).toBe('sichuan');
  });

  it('「想吃牛肉面」→ dishTerms=[牛肉面]，不只搜店名', () => {
    const slots = findFood('想吃牛肉面');
    expect(slots.query).toBeUndefined();
    expect(String(slots.offeringTerms ?? '')).toContain('牛肉面');
  });

  it('「清真川菜」→ halal=true 且 cuisine=sichuan，两个条件都不丢', () => {
    const slots = findFood('清真川菜');
    expect(slots.query).toBeUndefined();
    expect(slots.cuisine).toBe('sichuan');
    expect(slots.halal).toBe(true);
  });

  it('「八个人吃饭，要包间」→ partySize=8 且 privateRoom=true', () => {
    const slots = findFood('八个人吃饭，要包间');
    expect(slots.query).toBeUndefined();
    expect(slots.partySize).toBe(8);
    expect(slots.privateRoom).toBe(true);
  });
});

describe('Phase 0 —— 休闲：品类 / 具体服务 / 属性分层', () => {
  it('「找足疗」→ kind=foot_massage，不退化成店名', () => {
    const slots = findLeisure('找足疗');
    expect(slots.query).toBeUndefined();
    expect(slots.kind).toBe('foot_massage');
  });

  it('「肩颈按摩」→ 作为服务项目检索，不退化成休闲商户名', () => {
    const slots = findLeisure('找肩颈按摩');
    expect(slots.query).toBeUndefined();
    expect(String(slots.offeringTerms ?? '')).toContain('肩颈按摩');
  });

  it('「洗澡还能按摩」→ 两个品类 AND，不只保留一个词', () => {
    const slots = findLeisure('洗澡还能按摩');
    expect(slots.query).toBeUndefined();
    const kinds = String(slots.kindCodes ?? slots.kind ?? '');
    expect(kinds).toContain('bathhouse');
    expect(kinds).toContain('massage');
  });

  it('「打台球，能停大车」→ billiards + parkingTag=large_truck', () => {
    const slots = findLeisure('打台球，能停大车');
    expect(slots.query).toBeUndefined();
    expect(slots.kind).toBe('billiards');
    expect(slots.parkingTag).toBe('large_truck');
  });

  it('「边境足疗」→ 按商户名走，不泛化成所有足疗店', () => {
    const slots = findLeisure('边境足疗');
    expect(slots.merchantName).toBe('边境足疗');
    expect(slots.kind).toBeUndefined();
  });

  it('词典本身证明：「边境足疗」包含品类词 —— 单靠同义词匹配一定会误泛化', () => {
    // 这条不是缺陷，而是 Phase 1 必须做「名称优先于品类」的证据。
    expect(matchLeisureKindBySynonyms('边境足疗')).toEqual({ code: 'foot_massage', alias: '足疗' });
    expect(matchLeisureKindBySynonyms('足疗')).toEqual({ code: 'foot_massage', alias: '足疗' });
  });
});
