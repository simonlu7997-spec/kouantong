import { describe, expect, it } from 'vitest';
import { buildInventoryTemplate } from '../src/domain/inventory-template.ts';

describe('buildInventoryTemplate', () => {
  it('按周末/工作日生成价格', () => {
    // 2026-11-20 是周五；21、22 为周末。
    const rows = buildInventoryTemplate({
      from: '2026-11-20',
      to: '2026-11-22',
      totalRooms: 10,
      availableRooms: 8,
      weekdayPriceFen: 30000,
      weekendPriceFen: 38000,
    });
    expect(rows.map((row) => row.date)).toEqual(['2026-11-20', '2026-11-21', '2026-11-22']);
    expect(rows.map((row) => row.isWeekend)).toEqual([false, true, true]);
    expect(rows.map((row) => row.priceFen)).toEqual([30000, 38000, 38000]);
  });

  it('超过 31 天拒绝', () => {
    expect(() =>
      buildInventoryTemplate({
        from: '2026-11-01',
        to: '2026-12-31',
        totalRooms: 10,
        availableRooms: 10,
        weekdayPriceFen: 1,
        weekendPriceFen: 1,
      }),
    ).toThrow(/31/);
  });

  it('可售大于总量拒绝', () => {
    expect(() =>
      buildInventoryTemplate({
        from: '2026-11-20',
        to: '2026-11-21',
        totalRooms: 5,
        availableRooms: 6,
        weekdayPriceFen: 1,
        weekendPriceFen: 1,
      }),
    ).toThrow(/可售/);
  });
});
