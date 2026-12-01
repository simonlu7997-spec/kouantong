/**
 * 附近运力网格聚合单测（P0-6）：绝不暴露单车精度。
 */
import { describe, expect, it } from 'vitest';
import { aggregateFleetIntoGridCells } from '../src/domain/fleet-grid.ts';

describe('aggregateFleetIntoGridCells', () => {
  it('同格车辆合并计数，只返回网格中心', () => {
    const cells = aggregateFleetIntoGridCells([
      { lastLatitude: 44.21831, lastLongitude: 80.41462 },
      { lastLatitude: 44.21849, lastLongitude: 80.41478 },
    ]);
    expect(cells).toHaveLength(1);
    expect(cells[0]!.count).toBe(2);
    // 网格中心必须落在 0.01° 的整数倍上，坐标精度不优于网格
    // （用缩放后取整比较，避免浮点取模误差）
    expect(Math.round(cells[0]!.latitude * 100) / 100).toBe(cells[0]!.latitude);
    expect(Math.round(cells[0]!.longitude * 100) / 100).toBe(cells[0]!.longitude);
    expect(cells[0]!.latitude.toString().split('.')[1]?.length ?? 0).toBeLessThanOrEqual(2);
  });

  it('不同格分别计数，且不返回任何车辆标识', () => {
    const cells = aggregateFleetIntoGridCells([
      { lastLatitude: 44.2183, lastLongitude: 80.4146 },
      { lastLatitude: 44.3012, lastLongitude: 80.5023 },
    ]);
    expect(cells).toHaveLength(2);
    expect(cells.every((cell) => cell.count === 1)).toBe(true);
    const keys = Object.keys(cells[0]!);
    expect(keys.sort()).toEqual(['count', 'latitude', 'longitude']);
  });

  it('缺坐标的车辆被忽略（不产生 (0,0) 假点）', () => {
    const cells = aggregateFleetIntoGridCells([
      { lastLatitude: null, lastLongitude: 80.4 },
      { lastLatitude: 44.2, lastLongitude: null },
    ]);
    expect(cells).toEqual([]);
  });
});
