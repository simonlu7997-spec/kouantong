/**
 * @ktt/h5 / components / RideMapPicker —— 叫车上下车点选择（ARCH_SPEC §7.10 阶段一）。
 *
 * - 页内高德 JS API 2.0：定位、POI 搜索、点击地图选点、逆地理编码回填文字。
 * - Key 缺失 / 超时 / 加载失败时只显示三语降级，表单仍可手动填写。
 * - 坐标按 GCJ-02 解释，仅随需求单发布，不做跨坐标系转换。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { amapConfigFromBuildEnv, loadAmapSdk, type AmapLoadStatus } from '../lib/amap.ts';
import { bootstrapRideMap } from '../lib/ride-map-bootstrap.ts';
import { shortAddress } from '../lib/short-address.ts';

export interface RidePoint {
  text: string;
  lat: number;
  lng: number;
}

export type RidePointKind = 'origin' | 'destination';

interface AmapMapInstance {
  on?: (
    event: string,
    handler: (event: { lnglat: { getLng: () => number; getLat: () => number } }) => void,
  ) => void;
  setCenter?: (position: [number, number]) => void;
  setZoom?: (zoom: number) => void;
  setFitView?: () => void;
  resize?: () => void;
  destroy?: () => void;
}

interface AmapMarkerInstance {
  setPosition?: (position: [number, number]) => void;
  setMap?: (map: unknown) => void;
}

interface AmapGeocoderInstance {
  getAddress?: (
    position: [number, number],
    callback: (status: string, result: { regeocode?: { formattedAddress?: string } }) => void,
  ) => void;
}

interface AmapPoi {
  name?: string;
  address?: string;
  location?: { lng?: number; lat?: number };
}

interface AmapPlaceSearchInstance {
  search?: (
    keyword: string,
    callback: (status: string, result: { poiList?: { pois?: AmapPoi[] } }) => void,
  ) => void;
}

interface AmapGlobal {
  Map: new (container: HTMLElement, options: Record<string, unknown>) => AmapMapInstance;
  Marker: new (options: Record<string, unknown>) => AmapMarkerInstance;
  /** 高德 2.0 的插件按需加载：核心脚本里不一定存在。 */
  Geocoder?: new (options?: Record<string, unknown>) => AmapGeocoderInstance;
  PlaceSearch?: new (options?: Record<string, unknown>) => AmapPlaceSearchInstance;
  plugin?: (names: string[], callback: () => void) => void;
}

function amapGlobal(): AmapGlobal | null {
  const scope = globalThis as { AMap?: AmapGlobal };
  if (!scope.AMap || typeof scope.AMap.Map !== 'function') return null;
  return scope.AMap;
}

/** 高德首帧容器常为 0×0：构造后两帧各校正一次画布尺寸。 */
function scheduleResize(ref: { current: AmapMapInstance | null }): void {
  if (typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    ref.current?.resize?.();
    requestAnimationFrame(() => ref.current?.resize?.());
  });
}

export interface RideMapPickerProps {
  t: (key: string, values?: Record<string, string | number>) => string;
  origin: RidePoint | null;
  destination: RidePoint | null;
  onPick: (kind: RidePointKind, point: RidePoint) => void;
  /** 打开面板时默认选中的目标：点「目的地」那一行进来就该直接是选目的地。 */
  initialTarget?: RidePointKind;
  /** 打开面板时预填的搜索词（用于"定位此地址"：把文字地址做成候选让用户确认）。 */
  initialKeyword?: string;
  testId?: string;
}

export function RideMapPicker({
  t,
  origin,
  destination,
  onPick,
  initialTarget,
  initialKeyword,
  testId = 'ride-map-picker',
}: RideMapPickerProps) {
  const [status, setStatus] = useState<AmapLoadStatus | 'loading'>('loading');
  /** 2.0 的 Geocoder / PlaceSearch 属于插件，必须显式加载后才能 new。 */
  const [pluginsReady, setPluginsReady] = useState(false);
  const [target, setTarget] = useState<RidePointKind>(initialTarget ?? 'origin');
  const [keyword, setKeyword] = useState(initialKeyword ?? '');
  const [results, setResults] = useState<Array<{ name: string; address: string; lat: number; lng: number }>>([]);
  const [searching, setSearching] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<AmapMapInstance | null>(null);
  const originMarkerRef = useRef<AmapMarkerInstance | null>(null);
  const destinationMarkerRef = useRef<AmapMarkerInstance | null>(null);
  const targetRef = useRef<RidePointKind>('origin');
  const pickRef = useRef(onPick);
  const geocoderRef = useRef<AmapGeocoderInstance | null>(null);

  targetRef.current = target;
  pickRef.current = onPick;

  // 面板不卸载的情况下切换行（上车点 ↔ 目的地）也要跟着切目标。
  useEffect(() => {
    if (initialTarget) setTarget(initialTarget);
  }, [initialTarget]);

  /** 逆地理编码回填可读地址；失败时用坐标兜底，绝不静默丢点。 */
  const commitPoint = useCallback((kind: RidePointKind, lng: number, lat: number, fallbackText: string): void => {
    const finish = (address: string): void => {
      pickRef.current(kind, { text: address, lat, lng });
      setHint(null);
    };
    const geocoder = geocoderRef.current;
    if (!geocoder?.getAddress) {
      finish(fallbackText);
      return;
    }
    geocoder.getAddress([lng, lat], (result, payload) => {
      const address = payload?.regeocode?.formattedAddress;
      finish(result === 'complete' && typeof address === 'string' && address.length > 0 ? address : fallbackText);
    });
  }, []);

  // 1) 按需加载 SDK（不预置脚本、不重试）。
  useEffect(() => {
    let active = true;
    void loadAmapSdk(amapConfigFromBuildEnv()).then((next) => {
      if (active) setStatus(next);
    });
    return () => {
      active = false;
    };
  }, []);

  // 2) 核心 SDK 就绪后加载地理编码 / POI 搜索插件（2.0 不随核心提供）。
  useEffect(() => {
    if (status !== 'ready') return;
    const amap = amapGlobal();
    if (!amap) return;
    if (typeof amap.plugin !== 'function') {
      setPluginsReady(true);
      return;
    }
    let active = true;
    try {
      amap.plugin(['AMap.Geocoder', 'AMap.PlaceSearch'], () => {
        if (active) setPluginsReady(true);
      });
    } catch {
      if (active) setPluginsReady(true);
    }
    return () => {
      active = false;
    };
  }, [status]);

  // 3) 插件就绪后建图，并绑定点击选点。任何异常都降级，不让整页崩掉。
  useEffect(() => {
    if (status !== 'ready') return;
    const amap = amapGlobal();
    const container = containerRef.current;
    if (!amap || !container || mapRef.current) return;

    const center: [number, number] = [80.42, 44.2];
    // 初始化放在纯函数里：Map 失败→降级；Geocoder 缺失→只丢地理编码，底图照常。
    const bootstrapped = bootstrapRideMap(amap, container);
    if (!bootstrapped) {
      setStatus('error');
      return;
    }
    const map = bootstrapped.map as AmapMapInstance;
    mapRef.current = map;
    geocoderRef.current = bootstrapped.geocoder as AmapGeocoderInstance | null;

    map.on?.('click', (event) => {
      const lng = event.lnglat.getLng();
      const lat = event.lnglat.getLat();
      commitPoint(targetRef.current, lng, lat, t('ride.map.coordinateOnly'));
    });

    map.setCenter?.(center);
    scheduleResize(mapRef);

    return () => {
      map.destroy?.();
      mapRef.current = null;
      geocoderRef.current = null;
      originMarkerRef.current = null;
      destinationMarkerRef.current = null;
    };
  }, [status, commitPoint]);

  // 4) 上下车点变化时更新 marker 并自适应视野。
  useEffect(() => {
    if (status !== 'ready') return;
    const amap = amapGlobal();
    const map = mapRef.current;
    if (!amap || !map) return;

    const bind = (
      ref: { current: AmapMarkerInstance | null },
      point: RidePoint | null,
      color: string,
    ): void => {
      if (!point) {
        ref.current?.setMap?.(null);
        ref.current = null;
        return;
      }
      if (!ref.current) {
        ref.current = new amap.Marker({
          position: [point.lng, point.lat],
          anchor: 'bottom-center',
          content: '<div style="width:12px;height:12px;border-radius:50%;border:2px solid #fff;background:' + color + ';box-shadow:0 1px 4px rgba(0,0,0,.35)"></div>',
        });
      }
      ref.current.setPosition?.([point.lng, point.lat]);
      ref.current.setMap?.(map);
    };

    bind(originMarkerRef, origin, '#1f7ae0');
    bind(destinationMarkerRef, destination, '#e0551f');
    map.setFitView?.();
  }, [status, origin, destination]);

  const useCurrentLocation = (): void => {
    if (!('geolocation' in navigator)) {
      setHint(t('ride.geoUnsupported'));
      return;
    }
    setHint(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords;
        mapRef.current?.setCenter?.([longitude, latitude]);
        mapRef.current?.setZoom?.(15);
        commitPoint(targetRef.current, longitude, latitude, t('ride.map.myLocation'));
      },
      () => setHint(t('ride.geoDenied')),
      { timeout: 8000, maximumAge: 60_000 },
    );
  };

  // 5) 插件晚到也没关系：地图先出来，地理编码器就绪后补建。
  useEffect(() => {
    if (status !== 'ready' || !pluginsReady) return;
    const amap = amapGlobal();
    if (!amap || geocoderRef.current) return;
    const GeocoderCtor = amap.Geocoder;
    if (typeof GeocoderCtor === 'function') {
      geocoderRef.current = new GeocoderCtor({ radius: 500, extensions: 'base' });
    }
  }, [status, pluginsReady]);

  // 插件加载不阻塞底图；超时后放行，搜索不可用但地图仍可点选。
  useEffect(() => {
    if (status !== 'ready' || pluginsReady) return;
    const timer = window.setTimeout(() => setPluginsReady(true), 6000);
    return () => window.clearTimeout(timer);
  }, [status, pluginsReady]);

  const runSearch = (raw: string): void => {
    const amap = amapGlobal();
    const value = raw.trim();
    if (!amap || value.length === 0 || searching) return;
    const PlaceSearchCtor = amap.PlaceSearch;
    if (typeof PlaceSearchCtor !== 'function') {
      setHint(t('ride.map.searchFailed'));
      return;
    }
    setSearching(true);
    setHint(null);
    const searcher = new PlaceSearchCtor({ pageSize: 10, extensions: 'base' });
    searcher.search?.(value, (searchStatus, payload) => {
      setSearching(false);
      if (searchStatus !== 'complete') {
        setResults([]);
        setHint(t('ride.map.searchFailed'));
        return;
      }
      const pois = payload?.poiList?.pois ?? [];
      setResults(
        pois
          .map((poi) => ({
            name: poi.name ?? '',
            address: poi.address ?? '',
            lat: poi.location?.lat ?? Number.NaN,
            lng: poi.location?.lng ?? Number.NaN,
          }))
          .filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lng))
          .slice(0, 10),
      );
    });
  };

  const search = (): void => runSearch(keyword);

  // 「定位此地址」进入时自动搜一次，把文字地址变成可选候选（必须由用户确认后才落点）。
  const autoSearchedRef = useRef(false);
  useEffect(() => {
    if (status !== 'ready' || !pluginsReady) return;
    const value = (initialKeyword ?? '').trim();
    if (value.length === 0 || autoSearchedRef.current) return;
    autoSearchedRef.current = true;
    runSearch(value);
  }, [status, pluginsReady, initialKeyword]);

  if (status !== 'ready') {
    const text =
      status === 'loading'
        ? t('ride.map.loading')
        : status === 'missing_key'
          ? t('ride.map.missingKey')
          : t('ride.map.unavailable');
    return (
      <div className="ktt-muted" data-testid={testId + '-fallback'}>
        {text}
      </div>
    );
  }

  return (
    <div data-testid={testId}>
      {/* 与上方表单同款紧凑行：字体 10.5px / 输入框 38px，保证视觉一致 */}
      <div className="ride-row" style={{ marginBottom: 8 }}>
        <button
          type="button"
          className={'qchip qchip--tight' + (target === 'origin' ? ' is-active' : '')}
          onClick={() => setTarget('origin')}
          data-testid="ride-map-target-origin"
        >
          {t('ride.map.pickOrigin')}
        </button>
        <button
          type="button"
          className={'qchip qchip--tight' + (target === 'destination' ? ' is-active' : '')}
          onClick={() => setTarget('destination')}
          data-testid="ride-map-target-destination"
        >
          {t('ride.map.pickDestination')}
        </button>
        <button type="button" className="qchip qchip--tight" onClick={useCurrentLocation} data-testid="ride-map-locate">
          {t('ride.useLocation')}
        </button>
      </div>
      <div className="ride-row" style={{ marginBottom: 8 }}>
        <span className="ride-row__label">{t('ride.map.searchLabel')}</span>
        <input
          className="ride-row__input"
          aria-label={t('ride.map.searchLabel')}
          placeholder={t('ride.map.searchLabel')}
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          data-testid="ride-map-search-input"
        />
        <button type="button" className="qchip qchip--tight" onClick={search} disabled={searching} data-testid="ride-map-search">
          {searching ? t('ride.map.searching') : t('ride.map.search')}
        </button>
      </div>
      {results.length > 0 ? (
        <ul className="ktt-list" data-testid="ride-map-results">
          {results.map((item) => (
            <li key={item.name + item.lat + item.lng}>
              <button
                type="button"
                className="ktt-choice"
                onClick={() => {
                  mapRef.current?.setCenter?.([item.lng, item.lat]);
                  commitPoint(targetRef.current, item.lng, item.lat, item.name);
                  setResults([]);
                  setKeyword(item.name);
                }}
              >
                <span>{item.name}</span>
                <span className="ktt-card__desc">{shortAddress(item.address)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div
        ref={containerRef}
        data-testid={testId + '-canvas'}
        style={{ width: '100%', height: 240, borderRadius: 8, overflow: 'hidden', background: '#eef2f5' }}
      />
      <p className="ktt-muted" data-testid={testId + '-hint'}>
        {hint ?? t('ride.map.hint')}
      </p>
    </div>
  );
}
