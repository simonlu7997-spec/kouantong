/**
 * 任务 C：模型漏抽计数时的确定性补齐。只填空槽位，不覆盖、不猜测。
 */
import { describe, expect, it } from 'vitest';
import { extractCountSlots } from '../src/domain/slot-extraction.ts';
import { normalizeSlots } from '../src/domain/slots.ts';

describe('extractCountSlots', () => {
  it('叫车补齐乘车人数（中文/俄语/哈语）', () => {
    expect(extractCountSlots('request_ride', '叫车到火车站 3 个人', {})).toMatchObject({ passengerCount: 3 });
    expect(extractCountSlots('request_ride', 'такси на 2 пассажира', {})).toMatchObject({ passengerCount: 2 });
    expect(extractCountSlots('request_ride', '4 адам', {})).toMatchObject({ passengerCount: 4 });
  });

  it('住宿补齐房间数与人数', () => {
    expect(extractCountSlots('book_hotel', '订 2 间房，3 个人', {})).toMatchObject({
      roomCount: 2,
      guestCount: 3,
    });
  });

  it('代搜补齐数量', () => {
    expect(extractCountSlots('search_product', '要 5 个手机壳', {})).toMatchObject({ quantity: 5 });
  });

  it('不覆盖模型已给的值', () => {
    expect(extractCountSlots('request_ride', '3 个人', { passengerCount: 2 })).toMatchObject({ passengerCount: 2 });
  });

  it('无关意图不写入', () => {
    expect(extractCountSlots('find_food', '4 个人', {})).not.toHaveProperty('passengerCount');
  });

  it('超出合理范围不写入', () => {
    expect(extractCountSlots('request_ride', '99 个人', {})).not.toHaveProperty('passengerCount');
  });
});
describe('不得猜测的槽位', () => {
  it('叫车不默认行李规格（luggageNote 必须由用户明说）', () => {
    const slots = normalizeSlots('request_ride', {}, { text: '叫车从口岸到火车站' });
    expect(slots).not.toHaveProperty('luggageNote');
  });

  it('叫车不默认人数（passengerCount 只能来自用户或确定性抽取）', () => {
    const slots = normalizeSlots('request_ride', {}, { text: '叫车从口岸到火车站' });
    expect(slots).not.toHaveProperty('passengerCount');
  });
});
