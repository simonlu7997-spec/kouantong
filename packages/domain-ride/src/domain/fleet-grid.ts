/**
 * @ktt/domain-ride / domain / fleet-grid —— 附近运力网格聚合（P0-6）。
 *
 * 隐私口径：对外只暴露约 1.1km 网格中心的车辆数量，绝不暴露单车 id / 车牌 / 精确坐标。
 * 0.01° 在本地纬度约 1.1km；同格合并计数，移动查询中心点也无法重建单车轨迹。
 */

export const FLEET_GRID_DEGREES = 0.01;

export interface FleetCell {
  latitude: number;
  longitude: number;
  count: number;
}

export interface FleetPositionInput {
  lastLatitude: number | null;
  lastLongitude: number | null;
}

/** 把车辆位置聚合为网格中心；缺坐标的记录直接忽略。 */
export function aggregateFleetIntoGridCells(vehicles: ReadonlyArray<FleetPositionInput>): FleetCell[] {
  const buckets = new Map<string, FleetCell>();
  for (const vehicle of vehicles) {
    if (vehicle.lastLatitude === null || vehicle.lastLongitude === null) continue;
    const latitude = Math.round(vehicle.lastLatitude / FLEET_GRID_DEGREES) * FLEET_GRID_DEGREES;
    const longitude = Math.round(vehicle.lastLongitude / FLEET_GRID_DEGREES) * FLEET_GRID_DEGREES;
    const key = latitude.toFixed(2) + ',' + longitude.toFixed(2);
    const existing = buckets.get(key);
    if (existing) existing.count += 1;
    else {
      buckets.set(key, {
        latitude: Number(latitude.toFixed(2)),
        longitude: Number(longitude.toFixed(2)),
        count: 1,
      });
    }
  }
  return [...buckets.values()];
}
