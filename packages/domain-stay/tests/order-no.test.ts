/**
 * tests / 住宿订单号 —— 审查 P3-1：日期段必须按业务时区 Asia/Shanghai 计算。
 * 覆盖跨零点边界（UTC 16:00 == 上海次日 00:00；UTC 15:59 == 上海当日 23:59）与既有格式兼容性。
 */
import { describe, expect, it } from 'vitest';

import { generateOrderNo } from '../src/domain/dates.ts';

/** 2026-10-08T16:00:00Z → Asia/Shanghai 2026-10-09 00:00（跨日边界，次日）。 */
const CROSS_MIDNIGHT_UTC = new Date('2026-10-08T16:00:00.000Z');
/** 2026-10-08T15:59:59Z → Asia/Shanghai 2026-10-08 23:59:59（当日末刻）。 */
const BEFORE_MIDNIGHT_UTC = new Date('2026-10-08T15:59:59.000Z');

describe('generateOrderNo：Asia/Shanghai 日期口径（P3-1）', () => {
  it('UTC 16:00 == 上海次日 00:00，日期段取次日', () => {
    expect(generateOrderNo(CROSS_MIDNIGHT_UTC, 'abcd1234')).toBe('HT20261009ABCD1234');
  });

  it('UTC 15:59 == 上海当日 23:59，日期段仍取当日', () => {
    expect(generateOrderNo(BEFORE_MIDNIGHT_UTC, 'abcd1234')).toBe('HT20261008ABCD1234');
  });

  it('北京时间 00:00–07:59 不再落到前一天（UTC 月份末/年末边界）', () => {
    // UTC 2026-12-31T16:00:00Z == 上海 2027-01-01 00:00。
    expect(generateOrderNo(new Date('2026-12-31T16:00:00.000Z'), 'deadbeef')).toBe('HT20270101DEADBEEF');
    // UTC 2026-01-31T17:30:00Z == 上海 2026-02-01 01:30。
    expect(generateOrderNo(new Date('2026-01-31T17:30:00.000Z'), '00ff00ff')).toBe('HT2026020100FF00FF');
  });

  it('保持既有格式：HT + 8 位日期 + 8 位大写十六进制随机段', () => {
    const orderNo = generateOrderNo(new Date('2026-10-08T02:00:00.000Z'), '1a2b3c4d');
    expect(orderNo).toBe('HT202610081A2B3C4D');
    expect(orderNo).toMatch(/^HT\d{8}[0-9A-F]{8}$/);
    expect(orderNo).toHaveLength(18);
  });
});
