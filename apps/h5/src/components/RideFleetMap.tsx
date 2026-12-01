/**
 * @ktt/h5 / components / RideFleetMap —— 出行页顶部地图（ARCH_SPEC §3.5 / §7.10）
 *
 * 展示：用户当前位置（授权后）+ 附近已认证车辆（GET /rides/vehicles/nearby）。
 * 只做展示，不提供派单/排序/报价；地图不可用时降级为文字说明 + 车辆数量。
 */
import { useEffect, useRef, useState } from 'react';
import { amapConfigFromBuildEnv, loadAmapSdk, type AmapLoadStatus } from '../lib/amap.ts';

/**
 * 附近运力聚合单元（P0-6）：服务端只给约 1.1km 网格中心与车辆数，
 * 不含车辆 id / 车牌 / 精确坐标——前端也不再绘制个体车辆。
 */
export interface FleetCell {
  latitude: number;
  longitude: number;
  count: number;
}

interface AmapMapInstance {
  setCenter?: (position: [number, number]) => void;
  setZoom?: (zoom: number) => void;
  setFitView?: () => void;
  add?: (marker: unknown) => void;
  remove?: (marker: unknown) => void;
  destroy?: () => void;
  resize?: () => void;
}

interface AmapMarkerInstance {
  setMap?: (map: unknown) => void;
  setPosition?: (position: [number, number]) => void;
  setTitle?: (title: string) => void;
}

interface AmapGlobal {
  Map: new (container: HTMLElement, options: Record<string, unknown>) => AmapMapInstance;
  Marker: new (options: Record<string, unknown>) => AmapMarkerInstance;
}

function amapGlobal(): AmapGlobal | null {
  const scope = globalThis as { AMap?: AmapGlobal };
  if (!scope.AMap || typeof scope.AMap.Map !== 'function' || typeof scope.AMap.Marker !== 'function') return null;
  return scope.AMap;
}

const PORT_CENTER: [number, number] = [80.414614, 44.218381];

/**
 * 标记样式：司机与其他点必须一眼区分——
 * 司机＝绿色圆形 + 汽车图标；我的位置/上车点＝伊犁蓝圆形 + 人形图标；附近车＝浅蓝小圆点。
 * 用内联 SVG 而非图片资源：不增加请求、不依赖 CDN，颜色跟随品牌色。
 */
const DRIVER_ICON =
  '<div style="width:34px;height:34px;border-radius:999px;background:#1F9D55;border:2px solid #fff;box-shadow:0 2px 8px rgba(31,157,85,.45);display:flex;align-items:center;justify-content:center"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M3.6 15.6v-3.4L5.8 7h12.4l2.2 5.2v3.4"/><path d="M3.6 15.6h16.8"/><circle cx="7.4" cy="16.8" r="1.9"/><circle cx="16.6" cy="16.8" r="1.9"/></svg></div>';
const USER_ICON =
  '<div style="width:30px;height:30px;border-radius:999px;background:#0F5C88;border:2px solid #fff;box-shadow:0 2px 6px rgba(15,92,136,.35);display:flex;align-items:center;justify-content:center"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="3.2"/><path d="M5.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/></svg></div>';
/** 网格聚合标记：圆点 + 车辆数。 */
function fleetCellIcon(count: number): string {
  const label = count > 9 ? '9+' : String(count);
  return (
    '<div style="min-width:22px;height:22px;padding:0 5px;border-radius:999px;background:#7FB2D0;border:2px solid #fff;' +
    'box-shadow:0 1px 4px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center;' +
    'font:600 11px/1 system-ui,sans-serif;color:#fff">' +
    label +
    '</div>'
  );
}

export function RideFleetMap(props: {
  t: (key: string) => string;
  userPoint: { latitude: number; longitude: number } | null;
  /** 上车点（叫车单坐标）：司机接单后与车辆位置一起展示。 */
  pickup?: { lat: number; lng: number } | null;
  /** 司机当前位置：仅接单后由 /rides/:id/vehicle-location 轮询得到。 */
  driver?: { lat: number; lng: number } | null;
  cells: readonly FleetCell[];
  /** 定位状态：未授权时在地图下方给出「开启定位」入口，而不是静默缺一个点。 */
  geoStatus?: 'idle' | 'granted' | 'denied' | 'unsupported';
  onEnableLocation?: () => void;
  testId?: string;
}) {
  const testId = props.testId ?? 'ride-fleet-map';
  const [status, setStatus] = useState<AmapLoadStatus | 'loading'>('loading');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<AmapMapInstance | null>(null);
  const markersRef = useRef<AmapMarkerInstance[]>([]);

  useEffect(() => {
    let active = true;
    void loadAmapSdk(amapConfigFromBuildEnv()).then((next) => {
      if (active) setStatus(next);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (status !== 'ready') return undefined;
    const sdk = amapGlobal();
    const container = containerRef.current;
    if (!sdk || !container || mapRef.current) return undefined;
    const center: [number, number] = props.userPoint
      ? [props.userPoint.longitude, props.userPoint.latitude]
      : PORT_CENTER;
    mapRef.current = new sdk.Map(container, { zoom: 14, center, resizeEnable: true });
    return () => {
      mapRef.current?.destroy?.();
      mapRef.current = null;
      markersRef.current = [];
    };
  }, [status, props.userPoint]);

  // 车辆标记：每次数据变化重建（数量很小，重建比增量 diff 更可靠）
  useEffect(() => {
    if (status !== 'ready') return;
    const sdk = amapGlobal();
    const map = mapRef.current;
    if (!sdk || !map) return;
    for (const marker of markersRef.current) map.remove?.(marker);
    // 每格一个圆点，圆点内显示该格车辆数（不区分个体，避免被用于追踪）。
    markersRef.current = props.cells.map((cell) => {
      const marker = new sdk.Marker({
        position: [cell.longitude, cell.latitude],
        title: props.t('ride.vehiclesNearby') + ': ' + cell.count,
        content: fleetCellIcon(cell.count),
        anchor: 'center',
        map,
      });
      map.add?.(marker);
      return marker;
    });
    if (props.userPoint) {
      const me = new sdk.Marker({
        position: [props.userPoint.longitude, props.userPoint.latitude],
        title: props.t('ride.myLocation'),
        content: USER_ICON,
        anchor: 'center',
        // 压在附近车辆之上、司机之下：保证「我」始终可点可见
        zIndex: 150,
        map,
      });
      map.add?.(me);
      markersRef.current.push(me);
    }
    if (props.pickup) {
      const pin = new sdk.Marker({
        position: [props.pickup.lng, props.pickup.lat],
        title: props.t('ride.origin'),
        content: USER_ICON,
        anchor: 'center',
        zIndex: 160,
        map,
      });
      map.add?.(pin);
      markersRef.current.push(pin);
    }
    if (props.driver) {
      const driver = new sdk.Marker({
        position: [props.driver.lng, props.driver.lat],
        // 用「司机」作为标记提示，避免地图上再出现「司机位置」字样。
        title: props.t('ride.track.driver'),
        content: DRIVER_ICON,
        anchor: 'center',
        zIndex: 200,
        map,
      });
      map.add?.(driver);
      markersRef.current.push(driver);
      // 有「我」时用 setFitView 同时框住两者，避免把用户挤到可视区外。
      if (props.userPoint) map.setFitView?.();
      else map.setCenter?.([props.driver.lng, props.driver.lat]);
    }
  }, [status, props.cells, props.userPoint, props.pickup, props.driver, props.t]);

  return (
    <section className="ride-fleet-map" data-testid={testId}>
      {status === 'ready' ? <div ref={containerRef} className="ride-fleet-map__canvas" data-testid={testId + '-canvas'} /> : null}
      {status === 'loading' ? <p className="ktt-muted" data-testid={testId + '-loading'}>{props.t('ride.mapLoading')}</p> : null}
      {status !== 'ready' && status !== 'loading' ? (
        <p className="ktt-notice" data-testid={testId + '-degraded'}>{props.t('ride.mapUnavailable')}</p>
      ) : null}
      <div className="ride-fleet-map__meta">
        <span className="chip chip-green-outline" data-testid={testId + '-count'}>
          {props.t('ride.vehiclesNearby')}: {props.cells.reduce((sum, cell) => sum + cell.count, 0)}
        </span>
        {props.userPoint ? <span className="meta-9">{props.t('ride.myLocation')}</span> : null}
        {props.geoStatus && props.geoStatus !== 'granted' ? (
          <button type="button" className="chip chip-cream" data-testid={testId + '-geo-enable'} onClick={props.onEnableLocation}>
            {props.t('ride.geoEnable')}
          </button>
        ) : null}
        {props.driver ? <span className="meta-9" data-testid={testId + '-driver'}>{props.t('ride.track.driver')}</span> : null}
      </div>
    </section>
  );
}
