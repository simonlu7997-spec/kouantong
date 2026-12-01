/**
 * @ktt/admin / components / DriverLocationMap —— 司机接单台位置视图。
 *
 * 同屏展示两个点：
 *  - 乘客上车点（来自叫车单 originLat/originLng）
 *  - 司机自己的当前位置（浏览器定位，点「共享位置」时同步上报给乘客端）
 *
 * 只做展示，不参与派单/报价；坐标缺失时显式降级为文字说明。
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Tag } from 'antd';
import { amapConfigFromBuildEnv, loadAmapSdk } from '../lib/amap.ts';

interface AmapMapInstance {
  setFitView?: () => void;
  setCenter?: (position: [number, number]) => void;
  add?: (marker: unknown) => void;
  remove?: (marker: unknown) => void;
  destroy?: () => void;
}

interface AmapMarkerInstance {
  setMap?: (map: unknown) => void;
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

const PASSENGER_ICON =
  '<div style="width:32px;height:32px;border-radius:999px;background:#0F5C88;border:2px solid #fff;box-shadow:0 2px 8px rgba(15,92,136,.4);display:flex;align-items:center;justify-content:center"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="3.2"/><path d="M5.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/></svg></div>';
const DRIVER_ICON =
  '<div style="width:34px;height:34px;border-radius:999px;background:#1F9D55;border:2px solid #fff;box-shadow:0 2px 10px rgba(31,157,85,.45);display:flex;align-items:center;justify-content:center"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M3.6 15.6v-3.4L5.8 7h12.4l2.2 5.2v3.4"/><path d="M3.6 15.6h16.8"/><circle cx="7.4" cy="16.8" r="1.9"/><circle cx="16.6" cy="16.8" r="1.9"/></svg></div>';
const DEST_ICON =
  '<div style="width:28px;height:28px;border-radius:999px;background:#B08A3E;border:2px solid #fff;box-shadow:0 2px 6px rgba(176,138,62,.4);display:flex;align-items:center;justify-content:center"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M12 21s6.4-6 6.4-11a6.4 6.4 0 1 0-12.8 0c0 5 6.4 11 6.4 11z"/><circle cx="12" cy="10.2" r="2.2"/></svg></div>';

export interface DriverLocationMapProps {
  passenger: { lat: number; lng: number } | null;
  destination?: { lat: number; lng: number } | null;
  driver: { lat: number; lng: number } | null;
  /** 未授权定位时的重试入口。 */
  onEnableLocation?: () => void;
  height?: number;
}

export function DriverLocationMap(props: DriverLocationMapProps) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing_key' | 'timeout' | 'error'>('loading');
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
    const center: [number, number] = props.passenger
      ? [props.passenger.lng, props.passenger.lat]
      : [80.414614, 44.218381];
    mapRef.current = new sdk.Map(container, { zoom: 14, center, resizeEnable: true });
    return () => {
      mapRef.current?.destroy?.();
      mapRef.current = null;
      markersRef.current = [];
    };
    // 只在 SDK 就绪时初始化一次；后续坐标变化由下方 marker effect 处理。
  }, [status]);

  useEffect(() => {
    if (status !== 'ready') return;
    const sdk = amapGlobal();
    const map = mapRef.current;
    if (!sdk || !map) return;
    for (const marker of markersRef.current) map.remove?.(marker);
    markersRef.current = [];

    if (props.passenger) {
      const marker = new sdk.Marker({
        position: [props.passenger.lng, props.passenger.lat],
        title: '乘客位置',
        content: PASSENGER_ICON,
        anchor: 'center',
        zIndex: 150,
        map,
      });
      map.add?.(marker);
      markersRef.current.push(marker);
    }

    if (props.destination) {
      const marker = new sdk.Marker({
        position: [props.destination.lng, props.destination.lat],
        title: '目的地',
        content: DEST_ICON,
        anchor: 'center',
        zIndex: 140,
        map,
      });
      map.add?.(marker);
      markersRef.current.push(marker);
    }

    if (props.driver) {
      const marker = new sdk.Marker({
        position: [props.driver.lng, props.driver.lat],
        title: '我的位置',
        content: DRIVER_ICON,
        anchor: 'center',
        zIndex: 200,
        map,
      });
      map.add?.(marker);
      markersRef.current.push(marker);
    }

    if (props.passenger && props.driver) map.setFitView?.();
    else if (props.driver) map.setCenter?.([props.driver.lng, props.driver.lat]);
    else if (props.passenger) map.setCenter?.([props.passenger.lng, props.passenger.lat]);
  }, [status, props.passenger, props.destination, props.driver]);

  return (
    <div className="driver-location-map" data-testid="driver-location-map">
      {status === 'ready' ? (
        <div
          ref={containerRef}
          className="driver-location-map__canvas"
          style={props.height ? { height: props.height } : undefined}
          data-testid="driver-location-map-canvas"
        />
      ) : null}
      {status === 'loading' ? <Alert type="info" showIcon message="地图加载中…" /> : null}
      {status === 'missing_key' ? <Alert type="warning" showIcon message="未配置高德地图 Key，位置视图不可用" /> : null}
      {status === 'timeout' || status === 'error' ? <Alert type="warning" showIcon message="地图加载失败，请稍后重试" /> : null}
      {/* 状态标签浮在地图内左下角：整块高度与 H5 出行页地图一致（192px），不再额外占一行 */}
      <div className="driver-location-map__meta">
        <Tag color="blue" data-testid="driver-location-map-passenger">
          {props.passenger ? '乘客位置已定位' : '乘客未提供坐标'}
        </Tag>
        <Tag color="green" data-testid="driver-location-map-driver">
          {props.driver ? '我的位置已定位' : '我的位置未获取'}
        </Tag>
        {!props.driver && props.onEnableLocation ? (
          <button type="button" className="driver-location-map__enable" onClick={props.onEnableLocation} data-testid="driver-location-enable">
            开启定位
          </button>
        ) : null}
      </div>
    </div>
  );
}
