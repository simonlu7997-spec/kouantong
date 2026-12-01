import { describe, expect, it } from 'vitest';

import { computeOpenNowFromRows } from '../src/application/business-hours.ts';

/**
 * 营业中判定：业务时区 Asia/Shanghai（UTC+8）。
 * 2026-11-19 是周四（weekday=4），北京 12:00 = UTC 04:00。
 */
const THU_NOON_UTC = new Date('2026-11-19T04:00:00.000Z');

const weekdayRows = [
  { weekday: 4, openTime: '10:00', closeTime: '22:00', isClosed: false },
  { weekday: 5, openTime: '10:00', closeTime: '02:00', isClosed: false },
  { weekday: 6, openTime: null, closeTime: null, isClosed: true },
];

describe('computeOpenNowFromRows', () => {
  it('营业时间内 → true', () => {
    expect(computeOpenNowFromRows({ businessHours: weekdayRows, now: THU_NOON_UTC })).toBe(true);
  });

  it('营业时间外 → false', () => {
    const nightUtc = new Date('2026-11-19T14:30:00.000Z'); // 北京 22:30
    expect(computeOpenNowFromRows({ businessHours: weekdayRows, now: nightUtc })).toBe(false);
  });

  it('当日固定休息 → false', () => {
    const satNoon = new Date('2026-11-21T04:00:00.000Z');
    expect(computeOpenNowFromRows({ businessHours: weekdayRows, now: satNoon })).toBe(false);
  });

  it('跨零点营业（周五 01:00 仍在营业）→ true', () => {
    const friEarly = new Date('2026-11-20T17:00:00.000Z'); // 北京周五 01:00
    expect(computeOpenNowFromRows({ businessHours: weekdayRows, now: friEarly })).toBe(true);
  });

  it('特殊营业日优先于周表（临时休息 → false）', () => {
    expect(
      computeOpenNowFromRows({
        businessHours: weekdayRows,
        specialHours: [{ date: '2026-11-19', isClosed: true, openTime: null, closeTime: null }],
        now: THU_NOON_UTC,
      }),
    ).toBe(false);
  });

  it('特殊营业日改时（12:00–18:00）→ 12:00 为 true', () => {
    expect(
      computeOpenNowFromRows({
        businessHours: weekdayRows,
        specialHours: [{ date: '2026-11-19', isClosed: false, openTime: '12:00', closeTime: '18:00' }],
        now: THU_NOON_UTC,
      }),
    ).toBe(true);
  });

  it('没有任何营业时间数据 → null（不臆测）', () => {
    expect(computeOpenNowFromRows({ businessHours: [], now: THU_NOON_UTC })).toBeNull();
  });
});
