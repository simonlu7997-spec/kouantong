/**
 * @ktt/h5 / lib / ride-map-bootstrap —— 叫车地图初始化（纯函数，可在 node 环境测试）。
 *
 * 背景：高德 JS API 2.0 里 Geocoder / PlaceSearch 是**按需插件**，
 * 核心脚本就绪不代表它们存在。直接 new 会抛
 * `Geocoder is not a constructor`，进而把整个组件树炸掉。
 *
 * 规则：
 *  - Map 构造失败 → 返回 null，由调用方降级为「地图不可用」。
 *  - Geocoder 缺失或构造失败 → 只返回 null，绝不抛错（底图仍可用）。
 */

export interface BootstrapAmap<C> {
  Map: new (container: C, options: Record<string, unknown>) => unknown;
  Geocoder?: new (options?: Record<string, unknown>) => unknown;
}

export interface BootstrapResult {
  map: unknown;
  geocoder: unknown | null;
}

export function bootstrapRideMap<C>(
  amap: BootstrapAmap<C> | null,
  container: C,
): BootstrapResult | null {
  if (!amap || typeof amap.Map !== 'function' || !container) return null;

  let map: unknown;
  try {
    map = new amap.Map(container, { zoom: 12, resizeEnable: true, viewMode: '2D' });
  } catch {
    return null;
  }

  let geocoder: unknown | null = null;
  const GeocoderCtor = amap.Geocoder;
  if (typeof GeocoderCtor === 'function') {
    try {
      geocoder = new GeocoderCtor({ radius: 500, extensions: 'base' });
    } catch {
      geocoder = null;
    }
  }

  return { map, geocoder };
}
