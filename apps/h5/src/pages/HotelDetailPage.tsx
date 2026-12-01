/**
 * @ktt/h5 / pages / HotelDetailPage —— 携程式酒店详情（P0-13）。
 *
 * 数据：
 *   GET /merchants/:id?locale=   静态资料（名称、评分、地址、图集、设施、房型）
 *   GET /hotels/:id/offers       按日期/人数/间数算出的房型 × 价格方案
 *
 * 交互：
 *   - 改日期/间数/人数只重新拉 offers，不重载静态资料；
 *   - 房型按 roomType 分组，组内列方案（早餐/取消/支付方式/总价/余量）；
 *   - 底部吸底栏显示当前最低总价并滚动到房型区；
 *   - 选择方案后进入填单页（P0-14），参数全部走 URL，可刷新恢复。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { apiFetch, ensureAnonymousSession } from '../lib/api.ts';
import { AppShell } from '../components/AppShell.tsx';
import { Icon } from '../components/Icon.tsx';
import { openNavigationForItem } from '../lib/navigation.ts';
import { AdviceCard } from '../components/AdviceCard.tsx';
import { DetailSection } from '../components/DetailSection.tsx';
import { loadAdviceContext, saveAdviceContext, type AdviceContext } from '../lib/advice-context.ts';

interface RoomTypeView {
  roomTypeId: string;
  code: string;
  name: string;
  capacity: number;
  bedType: string | null;
  basePriceFen: number;
  depositFen: number;
}

/** GET /hotels/:id 的独立酒店投影（ARCH_SPEC-detail-pages-v1 §3.2）。 */
interface HotelDetailResponse {
  merchantId: string;
  displayName: string;
  addressText: string | null;
  /** §10 底部固定栏：对外电话（可空）。 */
  contactPhonePublic: string | null;
  latitude: number | null;
  longitude: number | null;
  profile: {
    originalName: string;
    translatedName: string | null;
    translationStatus: 'human' | 'machine_draft' | 'fallback_zh';
    hardConditions: {
      parkingVehicleClass: 'car_only' | 'van' | 'trailer' | 'unknown';
      russianFrontdeskState: 'yes' | 'no' | 'partial' | 'unknown';
      hotWaterState: 'all_day' | 'limited' | 'unknown';
      registrationMaterialState: 'passport_only' | 'passport_with_visa' | 'unknown';
    };
    metrics: {
      bedPriceFen: number | null;
      driveMinutesFromOrigin: number | null;
      frontdeskLive: boolean | null;
      availableTonight: boolean | null;
    };
    stayPolicy: {
      checkInTime: string | null;
      checkOutTime: string | null;
      depositFen: number | null;
      depositRefundMode: 'original_route';
      paymentMode: 'online_alipay' | 'pay_at_store' | 'unknown';
      depositNote: string | null;
    };
    roomTypes: Array<{
      roomTypeId: string;
      name: string;
      roomClass: 'bed' | 'room' | 'hourly' | 'unknown';
      priceFen: number;
      unit: 'per_bed' | 'per_room' | 'per_4h';
      includes: string[];
      remaining: number | null;
    }>;
    gallery: Array<{ url: string; sceneType: string; caption: string | null }>;
    parkingNote: string | null;
    facilities: string[];
    reviewsSummary: { average: number | null; sampleCount: number; sourceLabel: string };
  };
}

interface HotelDetailData {
  /** §10 底部固定栏：对外电话（可空）。 */
  contactPhonePublic?: string | null;
  merchant: {
    merchantId: string;
    displayName: string;
    summary: string;
    addressText: string;
    longitude: number | null;
    latitude: number | null;
    coverUrl?: string | null;
    ratingAvg?: number | null;
    reviewCount?: number;
    featureTags: string[];
    parkingTags: string[];
    halal: boolean;
    supportsKazakh: boolean;
    supportsRussian: boolean;
    avgPriceFen?: number | null;
  };
  hotelRoomTypes?: RoomTypeView[];
  images?: string[];
  facilities?: string[];
  /** 住宿政策档案；未配置时详情页回退到通用提示。 */
  hotelProfile?: {
    checkInTime: string;
    checkOutTime: string;
    depositPolicyCode: 'none' | 'cash_at_hotel' | 'card_preauth' | 'unknown';
    petsPolicyCode: 'not_allowed' | 'allowed' | 'on_request' | 'unknown';
    childrenPolicyCode: 'free_under_6' | 'free_under_12' | 'on_request' | 'not_allowed' | 'unknown';
    extraBedAvailable: boolean;
  } | null;
}

interface HotelOffer {
  roomTypeId: string;
  roomTypeCode: string;
  roomTypeName: string;
  capacity: number;
  ratePlanId: string;
  ratePlanCode: string;
  ratePlanName: string;
  mealType: 'none' | 'breakfast';
  breakfastCount: number;
  cancellationPolicyCode: 'non_refundable' | 'free_before_18_local_day_before' | 'manual_review';
  cancellationPolicySummary: string | null;
  paymentMode: 'online_split' | 'pay_at_hotel';
  nights: number;
  roomAmountFen: number;
  totalFen: number;
  availableRooms: number;
  scarce: boolean;
}

const FACILITY_LABEL: Record<string, string> = {
  '24h': '24 小时营业',
  card_payment: '刷卡',
  halal: '清真',
  invoice: '可开发票',
  kazakh_service: '哈萨克语服务',
  outdoor_seat: '露天座位',
  parking: '停车位',
  private_room: '包间',
  russian_service: '俄语服务',
  wheelchair: '无障碍通道',
  wifi: '无线网络',
  breakfast: '早餐',
  front_desk_24h: '24 小时前台',
  laundry: '洗衣',
  luggage: '行李寄存',
  elevator: '电梯',
  restaurant: '餐厅',
  gym: '健身房',
  pool: '泳池',
  spa: 'SPA',
  airport_shuttle: '接机',
};

function isoDate(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function yuan(fen: number): string {
  return '¥' + (fen / 100).toFixed(2);
}

export function HotelDetailPage() {
  const { merchantId } = useParams();
  const [searchParams] = useSearchParams();
  const { locale, t } = useLocale();
  const navigate = useNavigate();
  // 从列表页带过来的搜索条件：详情页必须沿用，否则用户改过的日期会丢。
  const paramCheckIn = searchParams.get('checkIn');
  const paramCheckOut = searchParams.get('checkOut');
  const paramRoomCount = searchParams.get('roomCount');
  const paramGuestCount = searchParams.get('guestCount');
  /** 司机判定：?role=driver 或 ?driver=1 直接认定；也兼容偏好里手动勾选。 */
  const paramIsDriver = searchParams.get('role') === 'driver' || searchParams.get('driver') === '1';

  const [data, setData] = useState<HotelDetailData | null>(null);
  /** 酒店独立投影：硬条件、三指标、住宿政策（GET /hotels/:id）。 */
  const [hotelProjection, setHotelProjection] = useState<HotelDetailResponse['profile'] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [checkIn, setCheckIn] = useState(paramCheckIn ?? isoDate(1));
  const [checkOut, setCheckOut] = useState(paramCheckOut ?? isoDate(2));
  const [roomCount, setRoomCount] = useState(paramRoomCount ?? '1');
  const [advicePrefs, setAdvicePrefs] = useState<AdviceContext>(() => {
    const saved = loadAdviceContext();
    return paramIsDriver ? { ...saved, isDriver: true } : saved;
  });
  const [guestCount, setGuestCountRaw] = useState(paramGuestCount ?? String(advicePrefs.partySize));
  const setGuestCount = (value: string): void => {
    setGuestCountRaw(value);
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 1) {
      const next = { ...advicePrefs, partySize: Math.min(20, Math.round(parsed)) };
      setAdvicePrefs(next);
      saveAdviceContext(next);
    }
  };
  const updatePrefs = (patch: Partial<AdviceContext>): void => {
    setAdvicePrefs((prev) => {
      const next = { ...prev, ...patch };
      saveAdviceContext(next);
      return next;
    });
  };

  const [offers, setOffers] = useState<HotelOffer[] | null>(null);
  const [offersLoading, setOffersLoading] = useState(false);
  const [offersError, setOffersError] = useState<string | null>(null);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [rideRequesting, setRideRequesting] = useState(false);
  const [facilitiesExpanded, setFacilitiesExpanded] = useState(false);
  const [heroIndex, setHeroIndex] = useState(0);
  const [roomsExpanded, setRoomsExpanded] = useState(false);

  const loadDetail = useCallback(async (): Promise<void> => {
    if (!merchantId) return;
    setLoading(true);
    setError(null);
    try {
      await ensureAnonymousSession(locale);
      // 独立酒店详情投影：不再复用商户详情，避免拿到餐饮字段语义。
      const detail = await apiFetch<HotelDetailResponse>('/hotels/' + merchantId + '?locale=' + locale);
      const profile = detail.profile;
      setHotelProjection(profile);
      const policy = profile.stayPolicy;
      setData({
        contactPhonePublic: detail.contactPhonePublic ?? null,
        merchant: {
          merchantId: detail.merchantId,
          displayName: detail.displayName,
          summary: '',
          addressText: detail.addressText ?? '',
          longitude: detail.longitude,
          latitude: detail.latitude,
          featureTags: [],
          parkingTags: [],
          halal: false,
          supportsKazakh: false,
          supportsRussian: false,
          avgPriceFen: profile.metrics.bedPriceFen,
          ratingAvg: profile.reviewsSummary.average,
          reviewCount: profile.reviewsSummary.sampleCount,
        },
        hotelRoomTypes: profile.roomTypes.map((room) => ({
          roomTypeId: room.roomTypeId,
          code: room.roomClass,
          name: room.name,
          capacity: 1,
          bedType: null,
          basePriceFen: room.priceFen,
          depositFen: policy.depositFen ?? 0,
        })),
        images: profile.gallery.map((item) => item.url),
        facilities: profile.facilities,
        // 旧政策块继续可读；新字段走 hotelProjection。
        hotelProfile:
          policy.checkInTime !== null || policy.checkOutTime !== null
            ? {
                checkInTime: policy.checkInTime ?? '14:00',
                checkOutTime: policy.checkOutTime ?? '12:00',
                depositPolicyCode: (policy.depositFen ?? 0) > 0 ? 'cash_at_hotel' : 'none',
                petsPolicyCode: 'unknown',
                childrenPolicyCode: 'unknown',
                extraBedAvailable: false,
              }
            : null,
      });
    } catch {
      setError('hotel.detailNotFound');
    } finally {
      setLoading(false);
    }
  }, [merchantId, locale]);

  /** 只刷新报价：静态资料与会话都复用，避免改日期时整页闪烁。 */
  const loadOffers = useCallback(async (): Promise<void> => {
    if (!merchantId) return;
    if (checkOut <= checkIn) {
      setOffersError('hotel.dateRangeInvalid');
      setOffers(null);
      return;
    }
    setOffersLoading(true);
    setOffersError(null);
    try {
      await ensureAnonymousSession(locale);
      const params = new URLSearchParams({
        checkIn,
        checkOut,
        roomCount,
        guestCount,
        locale,
      });
      const result = await apiFetch<{ items: HotelOffer[] }>(
        '/hotels/' + merchantId + '/offers?' + params.toString(),
      );
      setOffers(result.items);
    } catch {
      setOffersError('hotel.offersFailed');
      setOffers(null);
    } finally {
      setOffersLoading(false);
    }
  }, [merchantId, checkIn, checkOut, roomCount, guestCount, locale]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    void loadOffers();
  }, [loadOffers]);

  const m = data?.merchant;
  const images = useMemo(() => {
    const list = data?.images ?? [];
    if (list.length > 0) return list;
    return m?.coverUrl ? [m.coverUrl] : [];
  }, [data?.images, m?.coverUrl]);

  /** 按房型分组：组内方案按总价升序。 */
  const grouped = useMemo(() => {
    const map = new Map<string, { name: string; capacity: number; items: HotelOffer[] }>();
    for (const offer of offers ?? []) {
      const current = map.get(offer.roomTypeId) ?? { name: offer.roomTypeName, capacity: offer.capacity, items: [] };
      current.items.push(offer);
      map.set(offer.roomTypeId, current);
    }
    for (const value of map.values()) value.items.sort((left, right) => left.totalFen - right.totalFen);
    return [...map.entries()];
  }, [offers]);

  /**
   * 小二哥建议（酒店）：按入住人数挑能住下的房型；单间住不下就按最大容量算需要几间。
   * 只用真实房型与价格，不生成库存或时效。
   */
  /** 主图轮播：最多 3 张，4 秒切换。 */
  const heroImages = useMemo(() => images.slice(0, 3), [images]);
  useEffect(() => {
    if (heroImages.length <= 1) {
      setHeroIndex(0);
      return;
    }
    const timer = setInterval(() => {
      setHeroIndex((current) => (current + 1) % heroImages.length);
    }, 4000);
    return () => clearInterval(timer);
  }, [heroImages.length]);

  const hotelAdvice = useMemo(() => {
    const guests = Math.max(1, Number(guestCount) || 1);
    const candidates = grouped
      .map(([, group]) => {
        const first = group.items[0];
        const nights = Math.max(1, first?.nights ?? 1);
        const capacity = Math.max(1, group.capacity || 1);
        return {
          name: group.name,
          capacity,
          priceFen: first?.totalFen ?? null,
          // 床位价：住一晚的房费 ÷ 可住人数，司机拼床位时用这个口径。
          bedPriceFen: first ? Math.round(first.totalFen / nights / capacity) : null,
        };
      })
      .filter(
        (item): item is { name: string; capacity: number; priceFen: number; bedPriceFen: number | null } =>
          item.priceFen !== null,
      );
    if (candidates.length === 0) return null;
    // 司机优先：只看三床房的床位价，拼床位更省。
    if (advicePrefs.isDriver) {
      const triple = candidates.find((item) => item.name.includes('三床') && item.bedPriceFen !== null);
      if (triple && triple.bedPriceFen !== null) {
        return { guests, rooms: 1, roomName: triple.name, priceFen: triple.bedPriceFen, driverBed: true };
      }
    }
    const fits = candidates
      .filter((item) => item.capacity >= guests)
      .sort((left, right) => left.priceFen - right.priceFen);
    const best = fits[0];
    if (best) {
      return { guests, rooms: 1, roomName: best.name, priceFen: best.priceFen, driverBed: false };
    }
    const biggest = [...candidates].sort((left, right) => right.capacity - left.capacity)[0];
    if (!biggest) return null;
    return {
      guests,
      rooms: Math.ceil(guests / biggest.capacity),
      roomName: biggest.name,
      priceFen: biggest.priceFen,
      driverBed: false,
    };
  }, [grouped, guestCount, advicePrefs.isDriver]);

  /** 口岸相关提示：只用档案里的真实字段，缺数据就不编。 */
  const hotelTips = useMemo(() => {
    const hard = hotelProjection?.hardConditions;
    const tips: string[] = [];
    if (hard) {
      if (hard.registrationMaterialState === 'passport_only') tips.push('detail.hotel.registration.passport');
      if (hard.registrationMaterialState === 'passport_with_visa') tips.push('detail.hotel.registration.passport_visa');
      if (hard.hotWaterState === 'all_day') tips.push('detail.hotel.water.all_day');
      if (hard.hotWaterState === 'limited') tips.push('detail.hotel.water.limited');
      if (hard.parkingVehicleClass === 'car_only') tips.push('detail.hotel.parking.car');
      if (hard.parkingVehicleClass === 'van') tips.push('detail.hotel.parking.van');
      if (hard.parkingVehicleClass === 'trailer') tips.push('detail.hotel.parking.trailer');
    }
    if (hotelProjection?.metrics.availableTonight === true) {
      tips.push('detail.hotel.metrics.available_tonight');
    }
    // 偏好优先：需要停车 / 需要签证材料时，对应提示排到最前。
    if (advicePrefs.needsParking) {
      tips.sort((left, right) => Number(right.includes('parking')) - Number(left.includes('parking')));
    }
    if (advicePrefs.needsVisaInfo) {
      tips.sort((left, right) => Number(right.includes('registration')) - Number(left.includes('registration')));
    }
    return tips.slice(0, 3);
  }, [
    hotelProjection?.hardConditions,
    hotelProjection?.metrics.availableTonight,
    advicePrefs.needsParking,
    advicePrefs.needsVisaInfo,
  ]);

  /** 提示统一成「标签：值」格式，避免只剩一个孤零零的值。 */
  const hotelTipLines = hotelTips.map((key) => {
    if (key.startsWith('detail.hotel.registration.')) {
      return t('detail.advice.label.registration') + t('confirm.fieldSeparator') + t(key);
    }
    if (key.startsWith('detail.hotel.water.')) {
      return t('detail.advice.label.water') + t('confirm.fieldSeparator') + t(key);
    }
    if (key.startsWith('detail.hotel.parking.')) {
      return t('detail.advice.label.parking') + t('confirm.fieldSeparator') + t(key);
    }
    return t(key);
  });

  const ratingText = m?.ratingAvg !== null && m?.ratingAvg !== undefined ? '★ ' + m.ratingAvg.toFixed(1) : '';
  const facilities = data?.facilities ?? [];
  const shownFacilities = facilitiesExpanded ? facilities : facilities.slice(0, 6);

  /** 一键打车：起点取用户定位，终点为酒店；坐标随 URL 带入打车页。 */
  const requestRide = (): void => {
    const merchant = data?.merchant;
    if (!merchant) return;
    const destination =
      merchant.displayName + (merchant.addressText ? '（' + merchant.addressText + '）' : '');
    const go = (originLat?: number, originLng?: number): void => {
      const params = new URLSearchParams({ origin: t('ride.myLocation'), destination });
      if (originLat !== undefined && originLng !== undefined) {
        params.set('originLat', String(originLat));
        params.set('originLng', String(originLng));
      }
      if (merchant.latitude !== null && merchant.longitude !== null) {
        params.set('destinationLat', String(merchant.latitude));
        params.set('destinationLng', String(merchant.longitude));
      }
      navigate('/ride?' + params.toString());
    };
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      setRideRequesting(true);
      navigator.geolocation.getCurrentPosition(
        (position) => {
          setRideRequesting(false);
          go(position.coords.latitude, position.coords.longitude);
        },
        () => {
          setRideRequesting(false);
          go();
        },
        { enableHighAccuracy: false, timeout: 4000, maximumAge: 60000 },
      );
      return;
    }
    go();
  };

  const chooseOffer = (offer: HotelOffer): void => {
    const params = new URLSearchParams({
      offerId: offer.ratePlanId,
      roomTypeId: offer.roomTypeId,
      checkIn,
      checkOut,
      roomCount,
      guestCount,
      locale,
    });
    navigate('/hotels/' + (merchantId ?? '') + '/book?' + params.toString());
  };

  return (
    <AppShell
      active="stay"
      testId="hotel-detail"
      footer={
        m ? (
          <div className="merchant-action-row" data-testid="hotel-action-bar">
            {data?.contactPhonePublic ? (
              <a className="merchant-action-btn" data-testid="hotel-action-call" href={'tel:' + data.contactPhonePublic}>
                <Icon name="phone" size={18} />
                <span>{t('detail.hotel.m10.call')}</span>
              </a>
            ) : null}
            <button
              type="button"
              className="merchant-action-btn"
              data-testid="hotel-action-navigate"
              onClick={() => {
                if (m.latitude !== null && m.longitude !== null) {
                  openNavigationForItem({
                    id: m.merchantId,
                    merchantId: m.merchantId,
                    name: m.displayName,
                    latitude: m.latitude,
                    longitude: m.longitude,
                    addressText: m.addressText ?? null,
                  });
                  return;
                }
                const keyword = [m.displayName, m.addressText].filter(Boolean).join(' ');
                window.location.href =
                  'https://uri.amap.com/search?keyword=' + encodeURIComponent(keyword) + '&city=' + encodeURIComponent('霍尔果斯');
              }}
            >
              <Icon name="pin" size={18} />
              <span>{t('detail.hotel.m10.navigate')}</span>
            </button>
            <button
              type="button"
              className="merchant-action-btn merchant-action-btn--primary"
              data-testid="hotel-action-ride"
              disabled={rideRequesting}
              onClick={requestRide}
            >
              <Icon name="ride" size={18} />
              <span>{rideRequesting ? t('hotel.rideLocating') : t('hotel.requestRide')}</span>
            </button>
          </div>
        ) : null
      }
    >
      <div className="page-head">
        <div className="row-gap10 align-center">
          <button
            type="button"
            className="round-btn round-btn--back"
            aria-label={t('common.back')}
            onClick={() => navigate(-1)}
          >
            <Icon name="back" size={17} />
          </button>
          <h1 className="page-title">{m?.displayName ?? t('hotel.detail')}</h1>
        </div>
      </div>

      {loading ? <p className="ktt-notice">{t('order.loading')}</p> : null}
      {!data && error ? <p className="ktt-notice">{t(error)}</p> : null}

      {m ? (
        <div className="col" style={{ gap: 12, paddingBottom: 88 }}>
          {/* 01 酒店主图：3 张轮播 */}
          <DetailSection no="01" title={t('hotel.section.gallery')} testId="hotel-gallery">
            <div className="pd-hero pd-hero--compact">
              {heroImages.length > 0 ? (
                <img
                  src={heroImages[heroIndex % heroImages.length]}
                  alt={m.displayName + ' ' + String(heroIndex + 1)}
                  onClick={() => setGalleryOpen(true)}
                  style={{ cursor: 'zoom-in' }}
                />
              ) : (
                <div className="pd-hero--empty" data-testid="hotel-gallery-empty">
                  {t('hotel.gallery.empty')}
                </div>
              )}
            </div>
            {heroImages.length > 1 ? (
              <div className="pd-dots" data-testid="hotel-gallery-dots">
                {heroImages.map((url, index) => (
                  <button
                    key={url + String(index)}
                    type="button"
                    className={index === heroIndex ? 'pd-dot is-active' : 'pd-dot'}
                    aria-label={'image ' + String(index + 1)}
                    onClick={() => setHeroIndex(index)}
                  />
                ))}
              </div>
            ) : null}
          </DetailSection>

          {/* 02 酒店信息：名称 + 评分 + 地址 */}
          <DetailSection no="02" title={t('hotel.section.info')}>
            <span className="merchant-name">{m.displayName}</span>
            <div className="merchant-headline" data-testid="hotel-rating">
              <span className="merchant-score">
                {ratingText || t('hotel.noRating')}
                {m.reviewCount ? ' · ' + String(m.reviewCount) : ''}
              </span>
            </div>
            <span className="pd-price-sub">{m.addressText}</span>
          </DetailSection>

          {/* 03 关键指标：床位价 / 从合作区开车 / 前台在线 */}
          <DetailSection no="03" title={t('hotel.section.metrics')} testId="hotel-metrics-section">
          {hotelProjection ? (
            <div className="row-between" data-testid="hotel-metrics">
              <div className="col" style={{ gap: 2 }}>
                <span className="meta-9">{t('detail.hotel.metrics.bed_price')}</span>
                <span className="strong-13">
                  {hotelProjection.metrics.bedPriceFen !== null
                    ? '¥' + (hotelProjection.metrics.bedPriceFen / 100).toFixed(0)
                    : t('hotel.noRating')}
                </span>
              </div>
              <div className="col" style={{ gap: 2 }}>
                <span className="meta-9">{t('detail.hotel.metrics.drive')}</span>
                <span className="strong-13">
                  {hotelProjection.metrics.driveMinutesFromOrigin !== null
                    ? String(hotelProjection.metrics.driveMinutesFromOrigin) + t('detail.hotel.unit.minutes')
                    : t('detail.hotel.state.unknown')}
                </span>
              </div>
              <div className="col" style={{ gap: 2 }} data-testid="hotel-availability">
                <span className="meta-9">{t('detail.hotel.metrics.availability')}</span>
                <span className="strong-13" data-testid="hotel-availability-value">
                  {offersLoading || offers === null
                    ? t('hotel.availability.unknown')
                    : grouped.length > 0
                      ? t('hotel.availability.yes')
                      : t('hotel.availability.no')}
                </span>
              </div>
            </div>
          ) : null}

          </DetailSection>

          {/* 04 房型与预订 */}
          <DetailSection no="04" title={t('hotel.roomTypes')} testId="hotel-rooms">
          <div className="bx-form" data-testid="hotel-date-bar">
            <div className="row-gap10">
              <div className="flex1">
                <label className="ktt-field">
                  <span>{t('hotel.checkIn')}</span>
                  <input type="date" value={checkIn} onChange={(event) => setCheckIn(event.target.value)} data-testid="hotel-detail-checkin" />
                </label>
              </div>
              <div className="flex1">
                <label className="ktt-field">
                  <span>{t('hotel.checkOut')}</span>
                  <input type="date" value={checkOut} onChange={(event) => setCheckOut(event.target.value)} data-testid="hotel-detail-checkout" />
                </label>
              </div>
            </div>
            <div className="row-gap10">
              <div className="flex1">
                <label className="ktt-field">
                  <span>{t('hotel.roomCount')}</span>
                  <input type="number" min="1" max="10" value={roomCount} onChange={(event) => setRoomCount(event.target.value)} />
                </label>
              </div>
              <div className="flex1">
                <label className="ktt-field">
                  <span>{t('hotel.guestCount')}</span>
                  <input type="number" min="1" max="20" value={guestCount} onChange={(event) => setGuestCount(event.target.value)} />
                </label>
              </div>
            </div>
          </div>

          <div id="hotel-rooms" className="col" style={{ gap: 8 }}>
            <span className="section-title sm">{t('hotel.roomTypes')}</span>
            {offersLoading ? <p className="ktt-notice">{t('hotel.loading')}</p> : null}
            {offersError ? <p className="ktt-notice">{t(offersError)}</p> : null}
            {!offersLoading && !offersError && grouped.length === 0 ? (
              <p className="ktt-notice" data-testid="hotel-offers-empty">{t('hotel.offersEmpty')}</p>
            ) : null}

            {(roomsExpanded ? grouped : grouped.slice(0, 3)).map(([roomTypeId, group]) => (
              <div key={roomTypeId} className="card" data-testid="hotel-room-group">
                <div className="row-between">
                  <span className="strong-11">{group.name}</span>
                  <span className="meta-9">{group.capacity} {t('hotel.guests')}</span>
                </div>
                <div className="col" style={{ gap: 8, marginTop: 8 }}>
                  {group.items.map((offer) => (
                    <div key={offer.ratePlanId} className="col" style={{ gap: 4, borderTop: '1px solid var(--ktt-line, #eee)', paddingTop: 8 }}>
                      <div className="row-between">
                        <span className="price">{yuan(offer.totalFen)}</span>
                        <Button size="sm" onClick={() => chooseOffer(offer)} testId="hotel-offer-select">
                          {t('hotel.book')}
                        </Button>
                      </div>
                      <span className="meta-9">
                        {[
                          offer.mealType === 'breakfast'
                            ? t('hotel.mealBreakfast') + (offer.breakfastCount > 0 ? ' ×' + String(offer.breakfastCount) : '')
                            : t('hotel.mealNone'),
                          offer.cancellationPolicyCode === 'non_refundable'
                            ? t('hotel.cancelNonRefundable')
                            : offer.cancellationPolicyCode === 'free_before_18_local_day_before'
                              ? t('hotel.cancelFreeBefore18')
                              : t('hotel.cancelManualReview'),
                          offer.paymentMode === 'online_split' ? t('hotel.payOnline') : t('hotel.payAtHotel'),
                        ].join(' · ')}
                      </span>
                      <span className="meta-9">
                        {offer.scarce
                          ? t('hotel.lastRooms').replace('{n}', String(offer.availableRooms))
                          : t('hotel.availableRooms')}
                        {' · '}
                        {t('hotel.totalForNights').replace('{n}', String(offer.nights))}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {grouped.length > 3 ? (
              <button
                type="button"
                className="qchip"
                style={{ alignSelf: 'flex-start' }}
                data-testid="hotel-rooms-toggle"
                onClick={() => setRoomsExpanded((value) => !value)}
              >
                {roomsExpanded
                  ? t('common.collapse')
                  : t('hotel.rooms.viewAll').replace('{n}', String(grouped.length))}
              </button>
            ) : null}
          </div>
          </DetailSection>

          {/* 05 小二哥说：按入住人数推房型 + 口岸提示 */}
          <DetailSection no="05" title={t('hotel.section.advice')} testId="hotel-recommendation">
          <div className="advice-controls" data-testid="hotel-advice-prefs">
            <button
              type="button"
              className="qchip"
              aria-pressed={advicePrefs.needsParking}
              onClick={() => updatePrefs({ needsParking: !advicePrefs.needsParking })}
            >
              {t('detail.advice.pref.parking')}
            </button>
            <button
              type="button"
              className="qchip"
              aria-pressed={advicePrefs.needsVisaInfo}
              onClick={() => updatePrefs({ needsVisaInfo: !advicePrefs.needsVisaInfo })}
            >
              {t('detail.advice.pref.visa')}
            </button>
            <button
              type="button"
              className="qchip"
              aria-pressed={advicePrefs.isDriver}
              onClick={() => updatePrefs({ isDriver: !advicePrefs.isDriver })}
              data-testid="hotel-advice-driver"
            >
              {t('detail.advice.pref.driver')}
            </button>
          </div>
          <AdviceCard
            testId="hotel-recommendation"
            lines={
              hotelAdvice
                ? [
                    hotelAdvice.driverBed
                      ? t('detail.advice.hotel.driverBed', {
                          room: hotelAdvice.roomName,
                          price: (hotelAdvice.priceFen / 100).toFixed(0),
                        })
                      : t('detail.advice.hotel.rooms', {
                          guests: String(hotelAdvice.guests),
                          rooms: String(hotelAdvice.rooms),
                          room: hotelAdvice.roomName,
                          price: (hotelAdvice.priceFen / 100).toFixed(0),
                        }),
                    ...hotelTipLines,
                  ]
                : hotelTipLines
            }
          />
          </DetailSection>

          {/* 06 客户评价 */}
          <DetailSection no="06" title={t('hotel.section.reviews')} testId="hotel-reviews">
            {hotelProjection && hotelProjection.reviewsSummary.sampleCount > 0 ? (
              <>
                <div className="pd-row">
                  <span>★ {hotelProjection.reviewsSummary.average !== null ? hotelProjection.reviewsSummary.average.toFixed(1) : '-'}</span>
                  <span>{String(hotelProjection.reviewsSummary.sampleCount)} {t('hotel.reviews')}</span>
                </div>
                <span className="pd-price-sub">{hotelProjection.reviewsSummary.sourceLabel}</span>
              </>
            ) : (
              <div className="pd-empty" data-testid="hotel-reviews-empty">
                {t('hotel.reviews.empty')}
              </div>
            )}
          </DetailSection>

          {/* 07 酒店政策 */}
          <DetailSection no="07" title={t('hotel.policyTitle')} testId="hotel-policy">
          <div className="col" style={{ gap: 4 }}>
            {data?.hotelProfile ? (
              <>
                <span className="meta-9">
                  {t('hotel.policyCheckTimes')
                    .replace('{in}', data.hotelProfile.checkInTime)
                    .replace('{out}', data.hotelProfile.checkOutTime)}
                </span>
                <span className="meta-9">{t('hotel.policyDeposit.' + data.hotelProfile.depositPolicyCode)}</span>
                <span className="meta-9">{t('hotel.policyPets.' + data.hotelProfile.petsPolicyCode)}</span>
                <span className="meta-9">{t('hotel.policyChildren.' + data.hotelProfile.childrenPolicyCode)}</span>
                {data.hotelProfile.extraBedAvailable ? (
                  <span className="meta-9">{t('hotel.policyExtraBed')}</span>
                ) : null}
              </>
            ) : (
              <>
                <span className="meta-9">{t('hotel.policyCheckIn')}</span>
                <span className="meta-9">{t('hotel.policyDeposit')}</span>
                <span className="meta-9">{t('hotel.policyPets')}</span>
              </>
            )}
          </div>

          <div className="col" style={{ gap: 4 }} data-testid="hotel-notice">
            <span className="section-title sm">{t('hotel.noticeTitle')}</span>
            <span className="meta-9">{t('hotel.noticePrice')}</span>
            <span className="meta-9">{t('hotel.noticePayment')}</span>
          </div>

          </DetailSection>

{/* 08 设施与服务 */}
          <DetailSection no="08" title={t('hotel.facilities')} testId="hotel-facilities">
          {facilities.length > 0 ? (
            <div className="col" style={{ gap: 6 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {shownFacilities.map((code) => (
                  <span key={code} className="qchip" style={{ fontSize: 11 }}>
                    {FACILITY_LABEL[code] ?? code}
                  </span>
                ))}
              </div>
              {facilities.length > 6 ? (
                <button type="button" className="qchip" style={{ alignSelf: 'flex-start' }} onClick={() => setFacilitiesExpanded((v) => !v)}>
                  {facilitiesExpanded ? t('common.collapse') : t('common.expand')}
                </button>
              ) : null}
            </div>
          ) : null}
          </DetailSection>

                    {m.summary ? <p className="meta-9">{m.summary}</p> : null}
        </div>
      ) : null}

      {galleryOpen && images.length > 0 ? (
        <div
          role="dialog"
          aria-modal="true"
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.92)', zIndex: 50, overflowY: 'auto', padding: 12 }}
        >
          <button
            type="button"
            onClick={() => setGalleryOpen(false)}
            aria-label={t('common.close')}
            style={{
              position: 'sticky',
              top: 0,
              marginLeft: 'auto',
              display: 'block',
              background: 'rgba(255,255,255,.18)',
              color: '#fff',
              border: 0,
              borderRadius: 999,
              padding: '6px 14px',
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            {t('common.close')}
          </button>
          {images.map((url, index) => (
            <img key={url + String(index)} src={url} alt={m?.displayName ?? ''} style={{ width: '100%', marginBottom: 10, borderRadius: 8 }} />
          ))}
        </div>
      ) : null}
    </AppShell>
  );
}
