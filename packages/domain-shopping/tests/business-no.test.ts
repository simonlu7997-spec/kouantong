/**
 * tests / 代搜业务单号 —— 审查 P3-1：日期段必须按业务时区 Asia/Shanghai 计算。
 * 覆盖跨零点边界与既有格式兼容性（SR/SP 前缀 + yyyymmdd + 8 位大写十六进制）。
 */
import { describe, expect, it } from 'vitest';

import { generateBusinessNo, generateRequestNo, generateShoppingOrderNo } from '../src/domain/ids.ts';

/** 2026-10-08T16:00:00Z → Asia/Shanghai 2026-10-09 00:00（跨日边界，次日）。 */
const CROSS_MIDNIGHT_UTC = new Date('2026-10-08T16:00:00.000Z');
/** 2026-10-08T15:59:59Z → Asia/Shanghai 2026-10-08 23:59:59（当日末刻）。 */
const BEFORE_MIDNIGHT_UTC = new Date('2026-10-08T15:59:59.000Z');

describe('业务单号：Asia/Shanghai 日期口径（P3-1）', () => {
  it('UTC 16:00 == 上海次日 00:00，SR/SP 日期段取次日', () => {
    expect(generateRequestNo(CROSS_MIDNIGHT_UTC, 'abcd-1234-hex')).toBe('SR20261009ABCD1234');
    expect(generateShoppingOrderNo(CROSS_MIDNIGHT_UTC, 'abcd-1234-hex')).toBe('SP20261009ABCD1234');
  });

  it('UTC 15:59 == 上海当日 23:59，日期段仍取当日', () => {
    expect(generateRequestNo(BEFORE_MIDNIGHT_UTC, 'abcd-1234-hex')).toBe('SR20261008ABCD1234');
    expect(generateShoppingOrderNo(BEFORE_MIDNIGHT_UTC, 'abcd-1234-hex')).toBe('SP20261008ABCD1234');
  });

  it('跨月/跨年边界按上海日历推进', () => {
    expect(generateBusinessNo('SP', new Date('2026-12-31T16:00:00.000Z'), 'deadbeef')).toBe('SP20270101DEADBEEF');
    expect(generateBusinessNo('SR', new Date('2026-01-31T17:30:00.000Z'), 'deadbeef')).toBe('SR20260201DEADBEEF');
  });

  it('保持既有格式：前缀 + 8 位日期 + 8 位大写十六进制（非十六进制字符被剔除）', () => {
    const no = generateBusinessNo('SP', new Date('2026-10-08T02:00:00.000Z'), 'xy-1a2b3c4d-zz');
    expect(no).toBe('SP202610081A2B3C4D');
    expect(no).toMatch(/^(SR|SP)\d{8}[0-9A-F]{8}$/);
    expect(no).toHaveLength(18);
  });
});
