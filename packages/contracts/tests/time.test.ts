/**
 * tests / 共享业务时区工具 —— 审查 P3-1：Asia/Shanghai 日期口径的唯一事实来源。
 * 覆盖 UTC 边界（16:00 == 上海次日 00:00；15:59 == 上海当日 23:59）与跨月/跨年。
 */
import { describe, expect, it } from 'vitest';

import { KTT_TIMEZONE, formatKttDate, kttCalendarDate } from '../src/index.ts';

describe('@ktt/contracts 业务时区工具（P3-1）', () => {
  it('时区常量集中定义为 Asia/Shanghai（UTC+8）', () => {
    expect(KTT_TIMEZONE).toBe('Asia/Shanghai');
  });

  it('跨零点边界：UTC 16:00 为上海次日，UTC 15:59 为上海当日', () => {
    expect(formatKttDate(new Date('2026-10-08T16:00:00.000Z'))).toBe('2026-10-09');
    expect(formatKttDate(new Date('2026-10-08T15:59:59.000Z'))).toBe('2026-10-08');
  });

  it('kttCalendarDate 返回年 / 月 / 日与 ISO 串一致', () => {
    const date = kttCalendarDate(new Date('2026-12-31T16:00:00.000Z'));
    expect(date).toEqual({ year: 2027, month: 1, day: 1, iso: '2027-01-01' });
    const end = kttCalendarDate(new Date('2026-01-31T17:30:00.000Z'));
    expect(end).toEqual({ year: 2026, month: 2, day: 1, iso: '2026-02-01' });
  });
});
