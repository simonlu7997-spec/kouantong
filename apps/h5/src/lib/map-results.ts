/**
 * @ktt/h5 / lib / map-results —— 结果地图的纯逻辑（Task 31 / ARCH_SPEC §7.3、§10.6）。
 *
 * 口径与 packages/contracts/src/public/index.ts 的 resolveMerchantLocation 保持一致：
 * 经纬度按 GCJ-02 解释，不做静默转换或重新标注；仅当一组经纬度同时有效（经度 -180..180、
 * 纬度 -90..90，且非 (0,0) 占位）时纳入地图；否则该结果仍留在列表中，但不绘制 marker、
 * 也不提供导航入口。
 */
import type { AmapLoadStatus } from './amap.ts';

export interface MapLocation {
  latitude: number;
  longitude: number;
  addressText: string | null;
}

export interface MapLocationSource {
  id: string;
  kind: string;
  name: string;
  merchantId?: string | null;
  location?: MapLocation | null;
}

export interface MapResultItem {
  /** 结果项 id（住宿为 roomTypeId，对话候选为 choiceId）。 */
  id: string;
  /** 商家 id：导航线索 POST /leads 需要；同一商家只绘制一个 marker。 */
  merchantId: string;
  name: string;
  latitude: number;
  longitude: number;
  addressText: string | null;
}

/** 地图只覆盖商家类结果：酒店、餐饮/休闲（不含购物商品候选）。 */
const MAP_KINDS = new Set(['hotel', 'merchant']);

/** 位置有效性：与 §7.3 契约同口径（区间 + 非 (0,0) 占位；不做坐标转换）。 */
export function isValidMapLocation(location: MapLocation | null | undefined): location is MapLocation {
  if (!location) return false;
  const { latitude, longitude } = location;
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return false;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  if (latitude < -90 || latitude > 90) return false;
  if (longitude < -180 || longitude > 180) return false;
  return !(latitude === 0 && longitude === 0);
}

/** 从结果项收集可上图项：只接受 hotel / merchant 且坐标有效的项。 */
export function collectMapItems(sources: readonly MapLocationSource[]): MapResultItem[] {
  const items: MapResultItem[] = [];
  for (const source of sources) {
    if (!MAP_KINDS.has(source.kind)) continue;
    if (!isValidMapLocation(source.location)) continue;
    const merchantId = merchantIdOf(source);
    // 缺失/空白 merchantId 不得回退到结果项 id（roomTypeId / choiceId 不是商家 id），该项仍留在列表但不上图。
    if (merchantId === null) continue;
    items.push({
      id: source.id,
      merchantId,
      name: source.name,
      latitude: source.location.latitude,
      longitude: source.location.longitude,
      addressText: source.location.addressText,
    });
  }
  return items;
}

/** 只有真实存在的 merchantId 才能上图：类型错误 / null / 空白一律视为缺失。 */
function merchantIdOf(source: MapLocationSource): string | null {
  const value = source.merchantId;
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/** 同一商家的多个房型/候选只保留一个 marker（保留列表中最先出现的项）。 */
export function dedupeByMerchant(items: readonly MapResultItem[]): MapResultItem[] {
  const seen = new Set<string>();
  const result: MapResultItem[] = [];
  for (const item of items) {
    if (seen.has(item.merchantId)) continue;
    seen.add(item.merchantId);
    result.push(item);
  }
  return result;
}

/**
 * 结果项 id → 商家 id：同一酒店的任意房型/候选（roomTypeId / choiceId）都解析到同一商家 marker，
 * 因此选中第二个房型时 marker 仍会选中并居中。
 */
export function resolveSelectedMerchantId(
  items: readonly MapResultItem[],
  selectedId: string | null,
): string | null {
  if (typeof selectedId !== 'string' || selectedId.length === 0) return null;
  const byItemId = items.find((item) => item.id === selectedId);
  if (byItemId) return byItemId.merchantId;
  const byMerchantId = items.find((item) => item.merchantId === selectedId);
  return byMerchantId ? byMerchantId.merchantId : null;
}

/** SDK 状态 → 可见降级文案 key；ready/loading 时为 null（不显示降级）。 */
export function mapDegradationKey(status: AmapLoadStatus | 'loading'): string | null {
  if (status === 'ready' || status === 'loading') return null;
  return 'map.unavailable';
}
