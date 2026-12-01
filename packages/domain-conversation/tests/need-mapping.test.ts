/**
 * Need 映射测试（Phase 1）：
 * intent + slots → Need 草稿；不生成任何业务资源；handoff 不含敏感字段。
 */
import { describe, expect, it } from 'vitest';
import { mapIntentToNeed } from '../src/domain/need-mapping.ts';

const fixed = {
  needId: '22222222-2222-4222-8222-222222222222',
  now: new Date('2026-11-06T07:00:00.000Z'),
  locale: 'zh-CN' as const,
};

describe('mapIntentToNeed', () => {
  it('search_product → purchase，handoff 只带描述', () => {
    const result = mapIntentToNeed({ ...fixed, intent: 'search_product', slots: { query: '雪地靴 36 码', budgetMaxFen: 30000 } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.need.kind).toBe('purchase');
    expect(result.handoff).toEqual({ kind: 'purchase', path: '/shop', query: { query: '雪地靴 36 码' } });
    expect(JSON.stringify(result.handoff)).not.toMatch(/phone|lat|lng|rawText/i);
  });

  it('request_ride → ride，只传地名，不生成坐标', () => {
    const result = mapIntentToNeed({
      ...fixed,
      intent: 'request_ride',
      slots: { origin: '霍尔果斯口岸', destination: '火车站', passengerCount: 2 },
      rawText: '我到口岸了，去火车站，两个人',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.need.kind).toBe('ride');
    expect(result.handoff).toEqual({
      kind: 'ride',
      path: '/ride',
      query: { origin: '霍尔果斯口岸', destination: '火车站', passengers: '2' },
    });
    expect(JSON.stringify(result.handoff)).not.toContain('44.');
  });

  it('request_ride 缺目的地 → missing_slots，不臆造', () => {
    const result = mapIntentToNeed({ ...fixed, intent: 'request_ride', slots: { origin: '口岸' } });
    expect(result).toEqual({ ok: false, reason: 'missing_slots', missingSlots: ['destination'] });
  });

  it('「订今晚的餐厅」不得进 purchase，落 discover 并给出提示', () => {
    const result = mapIntentToNeed({
      ...fixed,
      intent: 'book_hotel',
      slots: {},
      rawText: '帮我订今晚的餐厅',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.need.kind).toBe('discover');
    expect(result.notice).toBe('restaurant_no_booking');
    expect(result.handoff.path).toBe('/stay');
  });

  it('book_hotel 正常 → stay，日期/房间/人数齐全', () => {
    const result = mapIntentToNeed({
      ...fixed,
      intent: 'book_hotel',
      slots: { checkIn: '2026-11-07', checkOut: '2026-11-09', roomCount: 1, guestCount: 2 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.need.kind).toBe('stay');
    expect(result.handoff.query).toMatchObject({ checkIn: '2026-11-07', checkOut: '2026-11-09', rooms: '1', guests: '2' });
  });

  it('book_hotel 缺日期 → missing_slots', () => {
    const result = mapIntentToNeed({ ...fixed, intent: 'book_hotel', slots: { roomCount: 1, guestCount: 2 } });
    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== 'missing_slots') return;
    expect(result.missingSlots).toEqual(['checkIn', 'checkOut']);
  });

  it('find_food → discover(restaurant)', () => {
    const result = mapIntentToNeed({ ...fixed, intent: 'find_food', slots: { query: '火锅' } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.need.kind).toBe('discover');
    expect(result.handoff.query).toMatchObject({ query: '火锅', category: 'restaurant' });
  });

  it('非业务意图 → unsupported_intent', () => {
    expect(mapIntentToNeed({ ...fixed, intent: 'social', slots: {} })).toEqual({ ok: false, reason: 'unsupported_intent' });
  });

  it('俄语/哈萨克语 locale 正确映射 detectedLanguages', () => {
    const ru = mapIntentToNeed({ ...fixed, locale: 'ru-RU', intent: 'search_product', slots: { query: 'обувь' } });
    const kk = mapIntentToNeed({ ...fixed, locale: 'kk-KZ', intent: 'search_product', slots: { query: 'аяқ киім' } });
    expect(ru.ok && ru.need.detectedLanguages).toEqual(['ru']);
    expect(kk.ok && kk.need.detectedLanguages).toEqual(['kk']);
  });

  it('Need 草稿不携带业务资源标识（无订单/请求 id）', () => {
    const result = mapIntentToNeed({ ...fixed, intent: 'search_product', slots: { query: '充电宝' } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.need).not.toHaveProperty('orderId');
    expect(result.need).not.toHaveProperty('requestId');
    expect(result.need.stage).toBe('draft');
  });
});
