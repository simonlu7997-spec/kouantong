/**
 * @ktt/h5 / components / RideTrackMap —— 叫车单实时位置（只读）。
 *
 * - 蓝色 marker：乘客确认的上车点；橙色 marker：司机最近一次共享的位置。
 * - 仅在该单处于 open/contacted 且未过期时由调用方渲染；终态不展示。
 * - SDK 不可用时显示三语降级，不影响其余页面。
 */
import { useEffect, useRef, useState } from 'react';
import { amapConfigFromBuildEnv, loadAmapSdk, type AmapLoadStatus } from '../lib/amap.ts';

interface AmapMapInstance {
  setFitView?: () => void;
  resize?: () => void;
  destroy?: () => void;
}

interface AmapMarkerInstance {
  setPosition?: (position: [number, number]) => void;
  setMap?: (map: unknown) => void;
}

interface AmapGlobal {
  Map: new (container: HTMLElement, options: Record<string, unknown>) => AmapMapInstance;
  Marker: new (options: Record<string, unknown>) => AmapMarkerInstance;
}

export interface TrackPoint {
  lat: number;
  lng: number;
}

export interface RideTrackMapProps {
  t: (key: string, values?: Record<string, string | number>) => string;
  origin: TrackPoint | null;
  driver: TrackPoint | null;
  testId?: string;
  /** 图例文案覆盖：司机端视角里蓝点=乘客上车点、橙点=自己。 */
  originLabel?: string;
  driverLabel?: string;
}

function amapGlobal(): AmapGlobal | null {
  const scope = globalThis as { AMap?: AmapGlobal };
  if (!scope.AMap || typeof scope.AMap.Map !== 'function') return null;
  return scope.AMap;
}

function pin(color: string): string {
  return (
    '<div style="width:14px;height:14px;border-radius:50%;border:2px solid #fff;background:' +
    color +
    ';box-shadow:0 1px 4px rgba(0,0,0,.35)"></div>'
  );
}

export function RideTrackMap({
  t,
  origin,
  driver,
  testId = 'ride-track-map',
  originLabel,
  driverLabel,
}: RideTrackMapProps) {
  const [status, setStatus] = useState<AmapLoadStatus | 'loading'>('loading');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<AmapMapInstance | null>(null);
  const originMarkerRef = useRef<AmapMarkerInstance | null>(null);
  const driverMarkerRef = useRef<AmapMarkerInstance | null>(null);
  /** 只在「关注点变化」时自适应视野；司机每几秒移动一次不再触发缩放，避免地图抖动。 */
  const lastFitKeyRef = useRef<string>('');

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
    if (status !== 'ready') return;
    const amap = amapGlobal();
    const container = containerRef.current;
    if (!amap || !container || mapRef.current) return;

    try {
      mapRef.current = new amap.Map(container, { zoom: 13, resizeEnable: true, viewMode: '2D' });
    } catch {
      setStatus('error');
      return;
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => mapRef.current?.resize?.());
    }

    return () => {
      (mapRef.current as { destroy?: () => void } | null)?.destroy?.();
      mapRef.current = null;
      originMarkerRef.current = null;
      driverMarkerRef.current = null;
    };
  }, [status]);

  useEffect(() => {
    if (status !== 'ready') return;
    const amap = amapGlobal();
    const map = mapRef.current;
    if (!amap || !map) return;

    const bind = (
      ref: { current: AmapMarkerInstance | null },
      point: TrackPoint | null,
      color: string,
    ): void => {
      if (!point) {
        ref.current?.setMap?.(null);
        ref.current = null;
        return;
      }
      if (!ref.current) {
        ref.current = new amap.Marker({ position: [point.lng, point.lat], anchor: 'bottom-center', content: pin(color) });
      }
      ref.current.setPosition?.([point.lng, point.lat]);
      ref.current.setMap?.(map);
    };

    bind(originMarkerRef, origin, '#1f7ae0');
    bind(driverMarkerRef, driver, '#e0551f');

    // 关键：司机位置每 2–8 秒更新一次，如果每次都 setFitView，地图会反复缩放，
    // 观感就是"反应特别慢"。只有关注点（origin）变化或首次渲染时才重设视野。
    const fitKey = origin ? origin.lat.toFixed(5) + ',' + origin.lng.toFixed(5) : 'driver-only';
    if (fitKey !== lastFitKeyRef.current) {
      lastFitKeyRef.current = fitKey;
      map.setFitView?.();
    }
  }, [status, origin, driver]);

  if (status !== 'ready') {
    return (
      <p className="ktt-muted" data-testid={testId + '-fallback'}>
        {status === 'loading' ? t('ride.map.loading') : t('ride.track.unavailable')}
      </p>
    );
  }

  return (
    <div data-testid={testId}>
      <div
        ref={containerRef}
        data-testid={testId + '-canvas'}
        style={{ width: '100%', height: 220, borderRadius: 8, overflow: 'hidden', background: '#eef2f5' }}
      />
      <p className="ktt-muted" data-testid={testId + '-legend'}>
        <span style={{ color: '#1f7ae0' }}>●</span> {originLabel ?? t('ride.map.myLocation')}{' '}
        <span style={{ color: '#e0551f' }}>●</span> {driverLabel ?? t('ride.track.driver')}
      </p>
    </div>
  );
}
