/** 日期解析稳定性：模型漏抽槽位时，从用户原文确定性兜底提取。 */
import { describe, expect, it } from 'vitest';
import { extractHotelDatesFromText, normalizeSlots } from '../src/domain/slots.ts';

// 固定「今天」为 2026-10-17，避免测试随真实日期漂移。
const NOW = new Date('2026-10-17T02:00:00.000Z'); // Asia/Shanghai 10:00

describe('extractHotelDatesFromText（确定性兜底）', () => {
  it('「今天入住，后天离开」→ 今天 / 后天', () => {
    expect(extractHotelDatesFromText('今天入住，后天离开', NOW)).toEqual({
      checkIn: '2026-10-17',
      checkOut: '2026-10-19',
    });
  });

  it('带前后缀的整句也能解析', () => {
    expect(extractHotelDatesFromText('你好，帮我找一个在市政府附近的宾馆，今天入住，后天离开。', NOW)).toEqual({
      checkIn: '2026-10-17',
      checkOut: '2026-10-19',
    });
  });

  it('只说退房日时不臆造入住日', () => {
    expect(extractHotelDatesFromText('后天退房', NOW)).toEqual({ checkOut: '2026-10-19' });
  });

  it('绝对日期可解析', () => {
    expect(extractHotelDatesFromText('10月20日入住，10月22日离开', NOW)).toEqual({
      checkIn: '2026-10-20',
      checkOut: '2026-10-22',
    });
  });

  it('无日期表达返回空对象，绝不猜', () => {
    expect(extractHotelDatesFromText('帮我找个宾馆', NOW)).toEqual({});
    expect(extractHotelDatesFromText('', NOW)).toEqual({});
  });
});

describe('normalizeSlots 日期兜底', () => {
  it('模型漏抽 checkIn/checkOut 时从原文补齐', () => {
    const result = normalizeSlots('find_hotel', {}, { now: NOW, text: '今天入住，后天离开' });
    expect(result.checkIn).toBe('2026-10-17');
    expect(result.checkOut).toBe('2026-10-19');
  });

  it('模型已给出日期时不覆盖', () => {
    const result = normalizeSlots(
      'find_hotel',
      { checkIn: '2026-11-01', checkOut: '2026-11-03' },
      { now: NOW, text: '今天入住，后天离开' },
    );
    expect(result.checkIn).toBe('2026-11-01');
    expect(result.checkOut).toBe('2026-11-03');
  });

  it('模型只给入住日 + 原文有“住两晚”时推出退房日', () => {
    const result = normalizeSlots('find_hotel', { checkIn: '今天' }, { now: NOW, text: '今天入住，住两晚' });
    expect(result.checkIn).toBe('2026-10-17');
    expect(result.checkOut).toBe('2026-10-19');
  });
});
