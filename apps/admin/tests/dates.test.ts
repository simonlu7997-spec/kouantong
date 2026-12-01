import { describe, expect, it } from 'vitest';
import { enumerateDates, parseIsoDate } from '../src/lib/dates.ts';

describe('房态批量编辑日期展开（§7.4 最多 31 天）', () => {
  it('展开闭区间并跨月正确', () => {
    expect(enumerateDates('2026-10-09', '2026-10-11')).toEqual(['2026-10-09', '2026-10-10', '2026-10-11']);
    expect(enumerateDates('2026-10-31', '2026-11-01')).toEqual(['2026-10-31', '2026-11-01']);
  });

  it('单日区间返回一天', () => {
    expect(enumerateDates('2026-10-09', '2026-10-09')).toEqual(['2026-10-09']);
  });

  it('结束早于开始时报错', () => {
    expect(() => enumerateDates('2026-10-11', '2026-10-09')).toThrowError(/结束日期不能早于开始日期/);
  });

  it('超过 31 天时报错（防止越界写库存）', () => {
    expect(() => enumerateDates('2026-01-01', '2026-03-01')).toThrowError(/最多 31 天/);
  });

  it('非法日期格式被拒绝', () => {
    expect(() => parseIsoDate('2026-13-01')).toThrow();
    expect(() => parseIsoDate('2026/10/09')).toThrow();
  });
});
