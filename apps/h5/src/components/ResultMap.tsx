/**
 * @ktt/h5 / components / ResultMap —— 结果地图（Task 31）：高德 marker 与结果列表联动。
 *
 * - 只为「有有效坐标 + 有真实 merchantId」的酒店 / 餐饮 / 休闲结果绘制 marker；同一酒店的多房型合并为一个商家 marker。
 * - 选中联动按 merchantId 解析：同一酒店的任意房型被选中，marker 都选中并居中。
 * - 结果变化时移除已消失的旧 marker；marker click 始终使用最新代表项与最新 onSelect 回调。
 * - 地图 SDK/Key 不可用时展示三语可见降级，结果列表与导航入口保留。
 * - 不申请用户定位权限（不加载 AMap.Geolocation），也不在入口 index.html 预置脚本。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { amapConfigFromBuildEnv, loadAmapSdk, type AmapLoadStatus } from '../lib/amap.ts';
import { dedupeByMerchant, mapDegradationKey, resolveSelectedMerchantId, type MapResultItem } from '../lib/map-results.ts';

interface AmapMapInstance {
  setCenter?: (position: [number, number]) => void;
  setFitView?: () => void;
  /** 按当前容器尺寸重算画布（高德在容器尺寸变化后需要调用）。 */
  resize?: () => void;
}

interface AmapMarkerInstance {
  on?: (event: string, handler: () => void) => void;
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
  if (!scope.AMap || typeof scope.AMap.Map !== 'function') return null;
  if (typeof scope.AMap.Marker !== 'function') return null;
  return scope.AMap;
}

/**
 * 容器布局完成后主动校正高德画布尺寸。
 *
 * 高德的渲染画布尺寸来自「构造那一刻」的容器尺寸：React 首帧里容器往往还没完成布局，
 * 于是画布停在 0×0 —— 表现为「只有一个 marker、没有底图、不能缩放」。
 * resizeEnable 只跟随创建之后发生的尺寸变化，React 里这次 0→200 的变化它抓不到，
 * 所以在接下来两帧各显式校正一次。
 */
function scheduleMapResize(ref: { current: AmapMapInstance | null }): void {
  if (typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    ref.current?.resize?.();
    requestAnimationFrame(() => ref.current?.resize?.());
  });
}

export interface ResultMapProps {
  items: readonly MapResultItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNavigate: (item: MapResultItem) => void;
  t: (key: string) => string;
  testId?: string;
  /** 是否显示地图内的「导航」按钮；详情页由外层提供导航/打车入口时可关闭。 */
  showNavigate?: boolean;
}

export function ResultMap({
  items,
  selectedId,
  onSelect,
  onNavigate,
  t,
  testId = 'result-map',
  showNavigate = true,
}: ResultMapProps) {
  // 商家代表项（同一酒店多房型只留一个 marker）。
  const markers = useMemo(() => dedupeByMerchant(items), [items]);
  // 选中项按 merchantId 解析：列表里选中第二个房型时，同一商家 marker 也处于选中态。
  const selectedMerchantId = useMemo(() => resolveSelectedMerchantId(items, selectedId), [items, selectedId]);

  const [status, setStatus] = useState<AmapLoadStatus | 'loading'>('loading');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<AmapMapInstance | null>(null);
  const markerRef = useRef<Map<string, AmapMarkerInstance> | null>(null);
  // marker click 闭包需要拿到「最新」的代表项与 onSelect，避免结果更新后仍用旧回调 / 旧 item。
  const markersRef = useRef<readonly MapResultItem[]>(markers);
  const onSelectRef = useRef(onSelect);
  markersRef.current = markers;
  onSelectRef.current = onSelect;

  useEffect(() => {
    let cancelled = false;
    void loadAmapSdk(amapConfigFromBuildEnv()).then((next) => {
      if (!cancelled) setStatus(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // React 首帧里地图容器往往还没完成布局（此刻高度为 0）：这时建图会得到 0×0 的渲染
  // 画布 —— 表现就是「只有一个 marker、看不到底图、也不能缩放」（高德不会自己恢复）。
  // 因此等下一帧、容器确实有尺寸后再建图。
  const [layoutReady, setLayoutReady] = useState(false);
  useEffect(() => {
    if (layoutReady) return;
    if (typeof requestAnimationFrame !== 'function') {
      setLayoutReady(true);
      return;
    }
    const raf = requestAnimationFrame(() => setLayoutReady(true));
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
    };
  }, [layoutReady]);

  useEffect(() => {
    if (status !== 'ready' || markers.length === 0 || !layoutReady) return;
    const sdk = amapGlobal();
    const container = containerRef.current;
    if (!sdk || !container) return;
    const first = markers[0];
    if (!first) return;
    if (!mapRef.current) {
      mapRef.current = new sdk.Map(container, {
        zoom: 13,
        center: [first.longitude, first.latitude],
        // 高德默认不跟随容器尺寸变化（resizeEnable 默认 false）。React 首帧挂载与
        // 结果到达的时序会让容器在创建瞬间高度为 0，渲染画布于是停在 0×0：
        // 底图不绘制、也不能缩放（只剩 DOM marker）。开启后由高德自行按容器重算。
        resizeEnable: true,
      });
      // 双保险：创建后按「当前」容器尺寸再校正一次。
      mapRef.current?.resize?.();
    }
    const map = mapRef.current;
    scheduleMapResize(mapRef);
    const markerMap = markerRef.current ?? new Map<string, AmapMarkerInstance>();
    markerRef.current = markerMap;
    // 结果变化：先移除已不在当前结果中的旧 marker，避免残留。
    for (const [merchantId, marker] of markerMap) {
      if (markers.some((item) => item.merchantId === merchantId)) continue;
      marker.setMap?.(null);
      markerMap.delete(merchantId);
    }
    for (const item of markers) {
      const existing = markerMap.get(item.merchantId);
      if (existing) {
        // 代表项变化（价格/房型/位置/名称）：同步位置与标题，点击回调继续用最新代表项。
        existing.setPosition?.([item.longitude, item.latitude]);
        existing.setTitle?.(item.name);
        continue;
      }
      const marker = new sdk.Marker({ position: [item.longitude, item.latitude], title: item.name, map });
      const merchantId = item.merchantId;
      marker.on?.('click', () => {
        const latest =
          markersRef.current.find((candidate) => candidate.merchantId === merchantId) ?? item;
        onSelectRef.current(latest.id);
      });
      markerMap.set(merchantId, marker);
    }
    // 视野适配：手机视口约 390px 宽，只按第一个点居中会把其余商户挤出可视范围（Mac 宽窗口看不出来）。
    // 多个 marker 时让地图自动缩放到容纳全部点；单点保持固定 zoom，避免过度放大。
    if (markers.length > 1) {
      map.setFitView?.();
    }
  }, [status, markers, layoutReady]);

  useEffect(() => {
    if (status !== 'ready' || selectedMerchantId === null) return;
    const selected = markers.find((item) => item.merchantId === selectedMerchantId);
    if (selected) mapRef.current?.setCenter?.([selected.longitude, selected.latitude]);
  }, [status, markers, selectedMerchantId]);

  if (markers.length === 0) return null;
  const degraded = mapDegradationKey(status);
  // 地图自己的列表已移除（与下方详细结果重复）：只保留「当前选中商家 + 导航」一行。
  const selectedMarker =
    selectedMerchantId !== null
      ? (markers.find((item) => item.merchantId === selectedMerchantId) ?? null)
      : null;

  return (
    <section className="ktt-map" data-testid={testId}>
      <p className="ktt-section-title">{t('map.title')}</p>
      {status === 'ready' ? (
        <div
          ref={containerRef}
          className="ktt-map__canvas"
          data-testid={testId + '-canvas'}
          style={{ height: '200px', width: '100%' }}
        />
      ) : null}
      {status === 'loading' ? (
        <p className="ktt-muted" data-testid={testId + '-loading'}>
          {t('map.loading')}
        </p>
      ) : null}
      {degraded !== null ? (
        <p className="ktt-notice" data-testid={testId + '-degraded'}>
          {t(degraded)}
        </p>
      ) : null}
      {selectedMarker ? (
        <div className="ktt-row" data-testid={testId + '-selected'}>
          <span className="ktt-muted">{selectedMarker.name}</span>
          {showNavigate ? (
            <button type="button" className="ktt-map__nav" data-testid={testId + '-nav'} onClick={() => onNavigate(selectedMarker)}>
              {t('map.navigate')}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
