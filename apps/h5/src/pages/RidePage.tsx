/**
 * @ktt/h5 / pages / RidePage —— 出行叫车（ARCH_SPEC v1.0.20 §7.3 / Task 39）。
 *
 * 只做信息撮合：提交需求单后由资质车辆主动联系；页面不展示报价、不做派单。
 * 位置仅在用户主动点击「使用我的位置」时采集，且随单关闭即回收。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Field, LocaleSwitcher } from '@ktt/ui';
import { useSearchParams } from 'react-router-dom';
import { useLocale } from '../lib/i18n.ts';
import { SUPPORTED_LOCALES } from '../index.ts';
import { apiFetch, ensureAnonymousSession, newIdempotencyKey, ApiError } from '../lib/api.ts';
import { H5_ANALYTICS_EVENT, track } from '../lib/analytics.ts';
import { shortAddress } from '../lib/short-address.ts';
import { RideMapPicker, type RidePoint, type RidePointKind } from '../components/RideMapPicker.tsx';
import { RideFleetMap, type FleetCell } from '../components/RideFleetMap.tsx';
import { PromotionCard, type PromotionCardData } from '../components/PromotionCard.tsx';
import { TabBar } from '../components/TabBar.tsx';

/** 只按错误码映射安全文案：绝不把后端原始 message 直接抛给用户。 */
function rideErrorText(caught: unknown, t: (key: string) => string): string {
  if (caught instanceof ApiError) {
    if (caught.code === 'KTT_1002') return t('ride.errNotAllowed');
    if (caught.code === 'KTT_1003') return t('ride.errNotFound');
    if (caught.code === 'KTT_1004') return t('ride.errState');
    if (caught.code === 'NETWORK') return t('ride.errNetwork');
  }
  return t('ride.failed');
}

interface RideRequestView {
  rideRequestId: string;
  status: 'open' | 'contacted' | 'closed' | 'cancelled' | 'expired';
  originText: string;
  /** 上车点坐标：乘客端用于在轨迹图上标出自己的位置。 */
  originLat: number | null;
  originLng: number | null;
  destinationText: string;
  passengerCount: number;
  contacted: boolean;
  expiresAt: string;
  createdAt: string;
  /** 已应答车辆概要（仅 contacted 状态返回）：乘客核对车牌与车型。 */
  contactedVehicle?: {
    vehicleId: string;
    plateNo: string;
    driverName: string | null;
    vehicleModel?: string | null;
  } | null;
}

/** 投诉分类：value 落库，key 取三语文案。 */
const COMPLAINT_CATEGORIES: ReadonlyArray<readonly [string, string]> = [
  ['service', 'ride.complaint.cat.service'],
  ['late', 'ride.complaint.cat.late'],
  ['route', 'ride.complaint.cat.route'],
  ['other', 'ride.complaint.cat.other'],
];

export function RidePage() {
  const { locale, t, change } = useLocale();
  const [originText, setOriginText] = useState('');
  const [destinationText, setDestinationText] = useState('');
  // 表单只保留三行（上车地点/目的地/手机号），人数与行李沿用默认值提交。
  const [passengerCount, setPassengerCount] = useState('1');
  const [luggageNote] = useState('');
  /** 司机联系乘客用的手机号：加密入库，仅接单司机首次联系时返回一次。 */
  const [contactPhone, setContactPhone] = useState('');
  const [originPoint, setOriginPoint] = useState<RidePoint | null>(null);
  const [destinationPoint, setDestinationPoint] = useState<RidePoint | null>(null);
  const [request, setRequest] = useState<RideRequestView | null>(null);
  const [remainingSec, setRemainingSec] = useState(0);
  /** 司机最近一次共享的位置；仅 contacted 状态轮询。 */
  /** 投诉表单：分类 + 说明；提交后显示回执。 */
  const [complaintOpen, setComplaintOpen] = useState(false);
  const [complaintCategory, setComplaintCategory] = useState('service');
  const [complaintDetail, setComplaintDetail] = useState('');
  const [complaintSubmitting, setComplaintSubmitting] = useState(false);
  const [complaintNotice, setComplaintNotice] = useState<string | null>(null);
  const [driverLocation, setDriverLocation] = useState<{
    latitude: number;
    longitude: number;
    sharedAt: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 深链：/ride?rideId=xxx 直接打开该叫车单（仅本人可读，服务端按 visitor 校验）。
  const [searchParams] = useSearchParams();
  const deepLinkRideId = searchParams.get('rideId');
  // 来自对话交接的关联 id（?h=），用于计算错误 handoff 率。
  const handoffId = searchParams.get('h');
  useEffect(() => {
    if (!deepLinkRideId) return undefined;
    let active = true;
    void (async () => {
      try {
        await ensureAnonymousSession(locale);
        const data = await apiFetch<{ request: RideRequestView }>('/rides/' + deepLinkRideId);
        if (active) setRequest(data.request);
      } catch {
        /* 链接失效或不属于当前访客：忽略，保持表单可填写 */
      }
    })();
    return () => {
      active = false;
    };
  }, [deepLinkRideId, locale]);

  /** 顶部地图所需：用户位置 + 附近已认证车辆 + 广告位。 */
  const [userPoint, setUserPoint] = useState<{ latitude: number; longitude: number } | null>(null);
  /** 定位状态：驱动地图上的「我的位置」标记与「开启定位」入口。 */
  const [geoStatus, setGeoStatus] = useState<'idle' | 'granted' | 'denied' | 'unsupported'>('idle');
  const [fleetCells, setFleetCells] = useState<FleetCell[]>([]);
  const [pickerTarget, setPickerTarget] = useState<RidePointKind | null>(null);
  /** 打开选点面板时预填的搜索词（「定位此地址」用）。 */
  const [pickerKeyword, setPickerKeyword] = useState<string | undefined>(undefined);
  const [ad, setAd] = useState<PromotionCardData | null>(null);

  // 附近已认证车辆：拿到用户位置后才查；无位置时按口岸中心点查，保证列表非空。
  useEffect(() => {
    const center = userPoint ?? { latitude: 44.218381, longitude: 80.414614 };
    let active = true;
    void (async () => {
      try {
        // /rides/* 需要 kt_vid 访客身份：先建会话，否则 401 → 地图上永远 0 辆。
        await ensureAnonymousSession(locale);
        const data = await apiFetch<{ cells: FleetCell[] }>(
          '/rides/vehicles/nearby?latitude=' + center.latitude + '&longitude=' + center.longitude + '&radiusMeters=5000',
        );
        if (active) setFleetCells(data.cells ?? []);
      } catch {
        if (active) setFleetCells([]);
      }
    })();
    return () => {
      active = false;
    };
  }, [userPoint, locale]);

  // 出行页广告位（RIDE_FOOTER）
  useEffect(() => {
    void (async () => {
      try {
        const page = await apiFetch<{ items: PromotionCardData[] }>('/promotions?placement=RIDE_FOOTER&locale=' + locale);
        setAd(page.items[0] ? { ...page.items[0], placement: 'RIDE_FOOTER' } : null);
      } catch {
        setAd(null);
      }
    })();
  }, [locale]);

  /**
   * 读取当前定位并写入 userPoint —— 地图上的「我的位置」标记由它驱动。
   * 之前只有点「使用我的位置」才会定位，于是叫车后地图只剩司机一个点，
   * 用户会以为自己的位置丢了。现在进页面就定位一次，并允许失败后重试。
   */
  const locateMe = useCallback((): void => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoStatus('unsupported');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setUserPoint({ latitude: position.coords.latitude, longitude: position.coords.longitude });
        setGeoStatus('granted');
      },
      () => setGeoStatus('denied'),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
    );
  }, []);

  // 进页面即定位：地图先有「我」，司机点才有参照。
  useEffect(() => {
    locateMe();
  }, [locateMe]);

  // 停留期间每 10s 最多更新一次，避免旧坐标让「我」停在原地。
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation?.watchPosition) return undefined;
    let lastAt = 0;
    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        const now = Date.now();
        if (now - lastAt < 10000) return;
        lastAt = now;
        setUserPoint({ latitude: position.coords.latitude, longitude: position.coords.longitude });
        setGeoStatus('granted');
      },
      () => setGeoStatus((prev) => (prev === 'granted' ? prev : 'denied')),
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 },
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, []);

  /** 「使用我的位置」：定位后填入上车点（地图上的「我」由 locateMe 负责）。 */
  const useMyLocation = (): void => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError(t('ride.geoUnsupported'));
      setGeoStatus('unsupported');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const next = { latitude: position.coords.latitude, longitude: position.coords.longitude };
        setUserPoint(next);
        setGeoStatus('granted');
        setOriginPoint({ text: t('ride.myLocation'), lat: next.latitude, lng: next.longitude } as RidePoint);
        setOriginText(t('ride.myLocation'));
      },
      () => {
        setGeoStatus('denied');
        setError(t('ride.geoDenied'));
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const openAd = (promotion: PromotionCardData): void => {
    if (promotion.targetType === 'external_url' && promotion.targetValue.startsWith('https://')) {
      window.location.href = promotion.targetValue;
    } else if (promotion.targetType === 'app_target') {
      setPickerTarget(null);
    }
  };
  // 幂等键必须在「同一张单」的整个重试周期内保持稳定：每次点击都换键会造出多张需求单。
  const idempotencyKey = useRef(newIdempotencyKey());
  /** repost / 投诉各自保持稳定幂等键：双击或重试复用同一键，成功后才轮换。 */
  const repostKey = useRef(newIdempotencyKey());
  const complaintKey = useRef(newIdempotencyKey());

  useEffect(() => {
    if (!request || request.status === 'cancelled' || request.status === 'expired' || request.status === 'closed') {
      setRemainingSec(0);
      // 终态即回收定位：坐标不再随页面驻留内存。
      setOriginPoint(null);
      setDestinationPoint(null);
      return;
    }
    const tick = (): void => {
      const diff = Math.floor((new Date(request.expiresAt).getTime() - Date.now()) / 1000);
      setRemainingSec(Math.max(0, diff));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [request]);

  // 从对话或快捷入口带参数进入时预填地名；坐标仍需在地图上确认。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const origin = params.get('origin');
    const destination = params.get('destination');
    const passengers = params.get('passengers');
    if (origin) setOriginText(origin);
    if (destination) setDestinationText(destination);
    // 只预填人数；坐标仍必须由授权定位或地图选点产生。
    if (passengers && /^[1-9]$/.test(passengers)) setPassengerCount(passengers);

    // 从酒店详情等入口带坐标进来时，直接作为已确认点位（用户仍可在页面上改）。
    const num = (key: string): number | null => {
      const raw = params.get(key);
      if (!raw) return null;
      const value = Number(raw);
      return Number.isFinite(value) ? value : null;
    };
    const originLat = num('originLat');
    const originLng = num('originLng');
    if (originLat !== null && originLng !== null) {
      setOriginPoint({ text: origin ?? t('ride.myLocation'), lat: originLat, lng: originLng } as RidePoint);
    }
    const destinationLat = num('destinationLat');
    const destinationLng = num('destinationLng');
    if (destinationLat !== null && destinationLng !== null) {
      setDestinationPoint({ text: destination ?? '', lat: destinationLat, lng: destinationLng } as RidePoint);
    }
  }, []);

  const pickPoint = (kind: RidePointKind, point: RidePoint): void => {
    if (kind === 'origin') {
      setOriginText(point.text);
      setOriginPoint(point);
      return;
    }
    setDestinationText(point.text);
    setDestinationPoint(point);
  };

  const submit = async (): Promise<void> => {
    if (originText.trim().length === 0 || destinationText.trim().length === 0) {
      setError(t('ride.required'));
      return;
    }
    // HTML 的 min 属性挡不住脚本提交：这里显式校验为 1–9 的整数。
    const passengers = Number(passengerCount);
    if (!Number.isInteger(passengers) || passengers < 1 || passengers > 9) {
      setError(t('ride.passengersInvalid'));
      return;
    }
    // 没有手机号司机就无法联系乘客，因此发布前必须填写。
    const phoneDigits = contactPhone.replace(/\D/g, '');
    if (phoneDigits.length < 5 || phoneDigits.length > 20) {
      setError(t('ride.phoneInvalid'));
      return;
    }
    const startedAt = Date.now();
    track(H5_ANALYTICS_EVENT.businessActionStarted, {
      action: 'ride_publish',
      attempt: 0,
      ...(handoffId ? { handoffId } : {}),
    });
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ request: RideRequestView }>('/rides', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey.current },
        body: {
          locale,
          originText: originText.trim(),
          destinationText: destinationText.trim(),
          ...(destinationPoint
            ? { destinationLat: destinationPoint.lat, destinationLng: destinationPoint.lng }
            : {}),
          passengerCount: passengers,
          ...(luggageNote.trim().length > 0 ? { luggageNote: luggageNote.trim() } : {}),
          contactPhone: contactPhone.trim(),
          ...(originPoint ? { originLat: originPoint.lat, originLng: originPoint.lng } : {}),
        },
      });
      setRequest(data.request);
      track(H5_ANALYTICS_EVENT.businessActionResolved, {
        action: 'ride_publish',
        latencyMs: Date.now() - startedAt,
        ...(handoffId ? { handoffId } : {}),
      });
      // 坐标已随单提交，提交后立即清空，避免隐私数据在内存里长期驻留。
      setOriginPoint(null);
      setDestinationPoint(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'NETWORK') {
        track(H5_ANALYTICS_EVENT.businessActionUncertain, {
          action: 'ride_publish',
          ...(handoffId ? { handoffId } : {}),
        });
      }
      setError(rideErrorText(caught, t));
    } finally {
      setLoading(false);
    }
  };

  /** 与司机没谈拢：终止当前单并按累积排除名单重新发布。 */
  const repost = async (): Promise<void> => {
    if (!request) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ request: RideRequestView }>('/rides/' + request.rideRequestId + '/repost', {
        method: 'POST',
        headers: { 'Idempotency-Key': repostKey.current },
      });
      setRequest(data.request);
      idempotencyKey.current = newIdempotencyKey();
      repostKey.current = newIdempotencyKey();
    } catch (caught) {
      setError(rideErrorText(caught, t));
    } finally {
      setLoading(false);
    }
  };

  const submitComplaint = async (): Promise<void> => {
    if (!request) return;
    if (complaintDetail.trim().length === 0) {
      setError(t('ride.complaint.required'));
      return;
    }
    setComplaintSubmitting(true);
    setError(null);
    try {
      await apiFetch('/rides/' + request.rideRequestId + '/complaints', {
        method: 'POST',
        headers: { 'Idempotency-Key': complaintKey.current },
        body: { category: complaintCategory, detail: complaintDetail.trim() },
      });
      complaintKey.current = newIdempotencyKey();
      setComplaintNotice(t('ride.complaint.done'));
      setComplaintOpen(false);
      setComplaintDetail('');
    } catch (caught) {
      setError(rideErrorText(caught, t));
    } finally {
      setComplaintSubmitting(false);
    }
  };

  const cancel = async (): Promise<void> => {
    if (!request) return;
    setLoading(true);
    try {
      const data = await apiFetch<{ request: RideRequestView }>('/rides/' + request.rideRequestId + '/cancel', {
        method: 'POST',
      });
      setRequest(data.request);
    } catch (caught) {
      setError(rideErrorText(caught, t));
    } finally {
      setLoading(false);
    }
  };

  // 单状态轮询：司机联系后，乘客端需要自己发现「已被联系」，
  // 否则会一直停在 open，位置区块永远不出现。
  useEffect(() => {
    const requestId = request?.rideRequestId;
    const status = request?.status;
    if (!requestId || (status !== 'open' && status !== 'contacted')) return;
    let active = true;
    let timer: number | null = null;
    let controller: AbortController | null = null;

    const schedule = (): void => {
      timer = window.setTimeout(() => {
        void tick();
      }, 8_000);
    };

    // 递归 setTimeout：上一次请求结束后才排下一次，慢网络下不会叠加请求。
    const tick = async (): Promise<void> => {
      controller = new AbortController();
      try {
        const data = await apiFetch<{ request: RideRequestView }>('/rides/' + requestId, {
          signal: controller.signal,
        });
        if (!active) return;
        setRequest((previous) =>
          previous && previous.rideRequestId === data.request.rideRequestId ? data.request : previous,
        );
      } catch {
        // 状态刷新失败不影响页面其余部分。
      } finally {
        if (active) schedule();
      }
    };

    void tick();
    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
      controller?.abort();
    };
  }, [request?.rideRequestId, request?.status]);

  // 司机共享位置：contacted 期间每 10 秒拉一次；终态立即停止并清空。
  useEffect(() => {
    const requestId = request?.rideRequestId;
    const status = request?.status;
    if (!requestId || status !== 'contacted') {
      setDriverLocation(null);
      return;
    }
    let active = true;
    let timer: number | null = null;
    let controller: AbortController | null = null;

    // 实时追踪：司机端每 8 秒上报一次，这里 5 秒轮询，视觉上接近连续。
    const schedule = (): void => {
      timer = window.setTimeout(() => {
        void load();
      }, 5_000);
    };

    const load = async (): Promise<void> => {
      controller = new AbortController();
      try {
        const data = await apiFetch<{
          location: { latitude: number; longitude: number; sharedAt: string } | null;
        }>('/rides/' + requestId + '/vehicle-location', { signal: controller.signal });
        if (active) setDriverLocation(data.location);
      } catch {
        // 位置只是增强信息：拉取失败不打断叫车状态展示。
      } finally {
        if (active) schedule();
      }
    };

    void load();
    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
      controller?.abort();
    };
  }, [request?.rideRequestId, request?.status]);

  const minutes = Math.floor(remainingSec / 60);
  const seconds = remainingSec % 60;

  return (
    <div className="ktt-app bx-app" data-testid="ride-page">
      <div className="bx-screen">
        <div className="page-head">
          <div className="row-gap10 align-center">
            <div className="col">
              <h1 className="page-title">{t('ride.title')}</h1>
              <span className="page-sub">{t('ride.note')}</span>
            </div>
          </div>
          <div className="row-gap10 align-center">
            <LocaleSwitcher
              locales={SUPPORTED_LOCALES.map((value) => ({ value, label: t('locale.' + value) }))}
              current={locale}
              onChange={(next) => change(next as typeof locale)}
            />
          </div>
        </div>

        <div className="content pad0">
          {/* 顶部：高德地图（用户位置 + 附近已认证车辆）。原静态占位地图已移除。 */}
          <RideFleetMap
            t={t}
            userPoint={userPoint}
            geoStatus={geoStatus}
            onEnableLocation={locateMe}
            pickup={
              request && request.originLat !== null && request.originLng !== null
                ? { lat: request.originLat, lng: request.originLng }
                : null
            }
            driver={driverLocation ? { lat: driverLocation.latitude, lng: driverLocation.longitude } : null}
            cells={fleetCells}
            testId="ride-fleet-map"
          />
          {request === null ? (
            <>
              <div className="card ride-card">
                <div className="row-between">
                  <span className="card-head">{t('ride.title')}</span>
                  <span className="chip chip-cream">{t('ride.free')}</span>
                </div>

                <div className="ride-row" data-testid="ride-origin-row">
                  <span className="ride-row__label">{t('ride.originShort')}</span>
                  <input className="ride-row__input" aria-label={t('ride.origin')} placeholder={t('ride.origin')} value={originText} onChange={(event) => { setOriginText(event.target.value); setOriginPoint(null); }} data-testid="ride-origin" />
                  <button type="button" className="qchip qchip--tight" data-testid="ride-use-my-location" onClick={useMyLocation}>
                    {t('ride.useMyLocationShort')}
                  </button>
                  <button type="button" className="qchip qchip--tight" data-testid="ride-pick-origin" onClick={() => setPickerTarget('origin')}>
                    {t('ride.pickShort')}
                  </button>
                </div>

                {originText.trim().length > 0 && originPoint === null ? (
                  <p className="ktt-muted" data-testid="ride-origin-no-point">
                    {t('ride.originNoPoint')}{' '}
                    <button
                      type="button"
                      className="qchip qchip--tight"
                      data-testid="ride-locate-origin"
                      onClick={() => {
                        setPickerKeyword(originText.trim());
                        setPickerTarget('origin');
                      }}
                    >
                      {t('ride.locateAddress')}
                    </button>
                  </p>
                ) : null}

                <div className="ride-row" data-testid="ride-destination-row">
                  <span className="ride-row__label">{t('ride.destinationShort')}</span>
                  <input className="ride-row__input" aria-label={t('ride.destination')} placeholder={t('ride.destination')} value={destinationText} onChange={(event) => { setDestinationText(event.target.value); setDestinationPoint(null); }} data-testid="ride-destination" />
                  <button type="button" className="qchip qchip--tight" data-testid="ride-pick-destination" onClick={() => setPickerTarget('destination')}>
                    {t('ride.pickShort')}
                  </button>
                </div>

                {pickerTarget ? (
                  <RideMapPicker
                    t={t}
                    origin={originPoint}
                    destination={destinationPoint}
                    onPick={pickPoint}
                    initialTarget={pickerTarget}
                    {...(pickerKeyword !== undefined ? { initialKeyword: pickerKeyword } : {})}
                  />
                ) : null}

                <div className="ride-row" data-testid="ride-phone-row">
                  <span className="ride-row__label">{t('ride.phoneShort')}</span>
                  <input className="ride-row__input" aria-label={t('ride.phone')} placeholder={t('ride.phone')} type="tel" value={contactPhone} onChange={(event) => setContactPhone(event.target.value)} data-testid="ride-phone" />
                </div>
                <p className="ride-note" data-testid="ride-phone-hint">
                  {t('ride.phoneHint')}
                </p>
                <button type="button" className="primary-btn" data-testid="ride-submit" disabled={loading} onClick={() => void submit()}>
                  {loading ? t('ride.submitting') : t('ride.submit')}
                </button>
                <p className="ride-note">{t('ride.note')}</p>
              </div>
            </>
          ) : (
            <div className="card ride-card" data-testid="ride-status">
              <div className="row-between">
                <span className="card-head">
                  {shortAddress(request.originText)} → {shortAddress(request.destinationText)}
                </span>
                <span className="chip chip-cream">
                  {request.status === 'open'
                    ? t('ride.statusOpen')
                    : request.status === 'contacted'
                      ? t('ride.statusContacted')
                      : request.status === 'cancelled'
                        ? t('ride.statusCancelled')
                        : request.status === 'expired'
                          ? t('ride.statusExpired')
                          : t('ride.statusClosed')}
                </span>
              </div>
              <p className="strong-12" data-testid="ride-status-text">
                {request.status === 'open'
                  ? t('ride.statusOpen')
                  : request.status === 'contacted'
                    ? t('ride.statusContacted')
                    : request.status === 'cancelled'
                      ? t('ride.statusCancelled')
                      : request.status === 'expired'
                        ? t('ride.statusExpired')
                        : t('ride.statusClosed')}
              </p>

              {remainingSec > 0 ? (
                <p className="ktt-muted" data-testid="ride-countdown">
                  {t('ride.expiresIn')} {minutes}:{String(seconds).padStart(2, '0')}
                </p>
              ) : null}

              <div className="pt-row">
                <i className="pdot green" aria-hidden="true" />
                <span title={request.originText}>{shortAddress(request.originText)}</span>
              </div>
              <div className="pt-row">
                <i className="pdot gold" aria-hidden="true" />
                <span className="strong-pt" title={request.destinationText}>{shortAddress(request.destinationText)}</span>
              </div>

              {/* 司机位置改到顶部地图展示；这里只保留一行更新时间/等待提示，避免出现第二张地图。 */}
              {request.status === 'contacted' || driverLocation !== null ? (
                <p className="ktt-muted" data-testid="ride-track-status">
                  {driverLocation
                    ? t('ride.track.updated') + ' ' + new Date(driverLocation.sharedAt).toLocaleTimeString()
                    : t('ride.track.waiting')}
                </p>
              ) : null}

              {request.status === 'contacted' ? (
                <p className="ktt-muted" data-testid="ride-repost-hint">
                  {t('ride.repostHint')}
                </p>
              ) : null}

              {request.status === 'open' || request.status === 'contacted' ? (
                <div className="bx-card-actions">
                  <Button type="button" variant="ghost" onClick={cancel} disabled={loading} testId="ride-cancel">
                    {t('ride.cancel')}
                  </Button>
                  {request.status === 'contacted' ? (
                    <Button type="button" variant="ghost" onClick={() => void repost()} disabled={loading} testId="ride-repost">
                      {t('ride.repost')}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <button
                  type="button"
                  className="primary-btn"
                  data-testid="ride-again"
                  onClick={() => {
                    setRequest(null);
                    setOriginPoint(null);
                    setDestinationPoint(null);
                    idempotencyKey.current = newIdempotencyKey();
                  }}
                >
                  {t('ride.again')}
                </button>
              )}

              <div className="bx-card-actions">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setComplaintOpen((value) => !value)}
                  testId="ride-complaint-open"
                >
                  {t('ride.complaint.open')}
                </Button>
              </div>

              {complaintOpen ? (
                <div className="bx-form" data-testid="ride-complaint-form">
                  <p className="card-head">{t('ride.complaint.title')}</p>
                  <p className="ktt-muted">{t('ride.complaint.category')}</p>
                  <div className="bx-card-actions">
                    {COMPLAINT_CATEGORIES.map(([value, key]) => (
                      <Button
                        key={value}
                        type="button"
                        size="sm"
                        variant={complaintCategory === value ? 'primary' : 'ghost'}
                        onClick={() => setComplaintCategory(value)}
                      >
                        {t(key)}
                      </Button>
                    ))}
                  </div>
                  <Field
                    label={t('ride.complaint.detail')}
                    value={complaintDetail}
                    onChange={setComplaintDetail}
                    testId="ride-complaint-detail"
                  />
                  <button
                    type="button"
                    className="primary-btn"
                    data-testid="ride-complaint-submit"
                    disabled={complaintSubmitting}
                    onClick={() => void submitComplaint()}
                  >
                    {complaintSubmitting ? t('ride.complaint.submitting') : t('ride.complaint.submit')}
                  </button>
                </div>
              ) : null}

              {complaintNotice ? (
                <p className="ktt-notice" data-testid="ride-complaint-notice">
                  {complaintNotice}
                </p>
              ) : null}
            </div>
          )}

          {error ? (
            <p className="ktt-notice" data-testid="ride-error">
              {error}
            </p>
          ) : null}

          {/* 已应答车辆：车牌 + 车型（乘客核对用） */}
          {request?.contactedVehicle ? (
            <div className="card ride-card" data-testid="ride-vehicle">
              <span className="card-head">{t('ride.vehicleTitle')}</span>
              <div className="pt-row">
                <i className="pdot green" aria-hidden="true" />
                <span className="strong-pt" data-testid="ride-vehicle-plate">
                  {request.contactedVehicle.plateNo}
                </span>
              </div>
              <div className="row-gap10" style={{ flexWrap: 'wrap' }}>
                {request.contactedVehicle.vehicleModel ? (
                  <span className="chip chip-green" data-testid="ride-vehicle-model">
                    {request.contactedVehicle.vehicleModel}
                  </span>
                ) : null}
                {request.contactedVehicle.driverName ? (
                  <span className="chip chip-cream" data-testid="ride-vehicle-driver">
                    {request.contactedVehicle.driverName}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* 广告卡（RIDE_FOOTER） */}
          {ad ? (
            <PromotionCard promotion={ad} placement="RIDE_FOOTER" onOpen={openAd} testId="ride-ad" />
          ) : null}
        </div>

        <TabBar active="ride" />
      </div>
    </div>
  );
}
