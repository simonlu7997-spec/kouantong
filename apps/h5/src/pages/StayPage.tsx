/**
 * @ktt/h5 / pages / StayPage —— 吃住双分段（ARCH_SPEC_redesign_v2 §3.3）
 *
 * 住宿段：日期 → GET /hotels/availability → 预订（复用原 HotelPage 逻辑）。
 * 餐饮休闲段：GET /merchants（restaurant/leisure）→ 电话/导航/详情线索（到店现付，不建订单）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Field, LocaleSwitcher } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { SUPPORTED_LOCALES } from '../index.ts';
import { apiFetch, type HotelChoice } from '../lib/api.ts';
import { H5_ANALYTICS_EVENT, track } from '../lib/analytics.ts';
import { openNavigationForItem } from '../lib/navigation.ts';
import { Icon } from '../components/Icon.tsx';
import { AppShell } from '../components/AppShell.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { shortAddress } from '../lib/short-address.ts';
import { loadStayFoodFilters, saveStayFoodFilters } from '../lib/stay-session.ts';
import { SkeletonList } from '../components/Skeleton.tsx';
import { OrderStatusCard } from '../components/OrderStatusCard.tsx';
import { PromotionCard, type PromotionCardData } from '../components/PromotionCard.tsx';

const ROOM_TYPE_OPTIONS = [
  { code: '', labelKey: 'hotel.roomType.all' },
  { code: 'AUTO-STD', labelKey: 'hotel.roomType.standard' },
  { code: 'AUTO-KING', labelKey: 'hotel.roomType.king' },
  { code: 'AUTO-TRIPLE', labelKey: 'hotel.roomType.triple' },
  { code: 'AUTO-DELUXE', labelKey: 'hotel.roomType.deluxe' },
  { code: 'AUTO-SUITE', labelKey: 'hotel.roomType.suite' },
];

function isoDate(offsetDays: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

/** 列表按酒店聚合：同一商家多房型只出现一次，展示最低可订价。 */
interface HotelGroup {
  merchantId: string;
  merchantName: string;
  cheapest: HotelChoice;
  roomTypeCount: number;
  minNightlyFen: number;
  maxAvailableRooms: number;
  hasBreakfast: boolean;
  distanceMeters: number | null;
  location: HotelChoice['location'];
}

interface FoodMerchant {
  merchantId: string;
  displayName: string;
  addressText: string;
  longitude: number | null;
  latitude: number | null;
  openNow?: boolean | null;
  avgPriceFen?: number | null;
  featureTags?: string[];
}

export function StayPage() {
  const { locale, t, change } = useLocale();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const segment = searchParams.get('segment') === 'food' ? 'food' : 'stay';
  const orderId = searchParams.get('orderId');
  // 来自对话交接的关联 id（?h=），用于错误 handoff 率与空预览统计。
  const handoffId = searchParams.get('h');

  // 住宿段状态
  const [checkIn, setCheckIn] = useState(isoDate(1));
  const [checkOut, setCheckOut] = useState(isoDate(2));
  const [guestCount, setGuestCount] = useState('1');
  const [roomCount, setRoomCount] = useState('1');
  const [roomTypeCode, setRoomTypeCode] = useState('');
  const [priceYuan, setPriceYuan] = useState('');
  /** 酒店名称关键词：字面包含匹配，支持中文/俄语/哈萨克语。 */
  const [hotelKeyword, setHotelKeyword] = useState('');
  /** 列表排序：价格优先（默认）或距离优先。 */
  const [sort, setSort] = useState<'price' | 'distance'>('price');
  const [items, setItems] = useState<HotelChoice[] | null>(null);

  // 交接后页面没有任何可用结果 = 空预览，计入错误 handoff 分子。
  useEffect(() => {
    if (handoffId && items !== null && items.length === 0) {
      track(H5_ANALYTICS_EVENT.previewEmpty, { page: 'stay', handoffId });
    }
  }, [handoffId, items]);

  /**
   * 对话 handoff 预填：只填表单，绝不自动提交。
   * 写操作（建单 / hold）必须由用户在本页显式点击触发。
   */
  useEffect(() => {
    const checkInParam = searchParams.get('checkIn');
    const checkOutParam = searchParams.get('checkOut');
    const guestsParam = searchParams.get('guests');
    const roomsParam = searchParams.get('rooms');
    const keywordParam = searchParams.get('q');
    const roomTypeParam = searchParams.get('roomType');
    const priceParam = searchParams.get('priceMax');
    const sortParam = searchParams.get('sort');
    if (checkInParam) setCheckIn(checkInParam);
    if (checkOutParam) setCheckOut(checkOutParam);
    if (guestsParam) setGuestCount(guestsParam);
    if (roomsParam) setRoomCount(roomsParam);
    if (keywordParam) setHotelKeyword(keywordParam);
    if (roomTypeParam) setRoomTypeCode(roomTypeParam);
    if (priceParam) setPriceYuan(priceParam);
    if (sortParam === 'distance' || sortParam === 'price') setSort(sortParam);
  }, [searchParams]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);


  // 餐饮休闲段状态
  const [foodQuery, setFoodQuery] = useState('');
  const [foodOpenNow, setFoodOpenNow] = useState(false);
  const [foodHalal, setFoodHalal] = useState(false);
  const [foodParking, setFoodParking] = useState(false);
  const [restaurants, setRestaurants] = useState<FoodMerchant[] | null>(null);
  const [leisureItems, setLeisureItems] = useState<FoodMerchant[] | null>(null);
  const [foodAd, setFoodAd] = useState<PromotionCardData | null>(null);

  const search = async (override?: {
    checkIn?: string;
    checkOut?: string;
    roomCount?: string;
    guestCount?: string;
    roomTypeCode?: string;
    priceYuan?: string;
    hotelKeyword?: string;
  }) => {
    const next = {
      checkIn: override?.checkIn ?? checkIn,
      checkOut: override?.checkOut ?? checkOut,
      roomCount: override?.roomCount ?? roomCount,
      guestCount: override?.guestCount ?? guestCount,
      roomTypeCode: override?.roomTypeCode ?? roomTypeCode,
      priceYuan: override?.priceYuan ?? priceYuan,
      hotelKeyword: override?.hotelKeyword ?? hotelKeyword,
    };
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        checkIn: next.checkIn,
        checkOut: next.checkOut,
        roomCount: next.roomCount,
        guestCount: next.guestCount,
        locale,
        ...(next.roomTypeCode ? { roomTypeCode: next.roomTypeCode } : {}),
        ...(Number(next.priceYuan) > 0 ? { priceMaxFen: String(Math.round(Number(next.priceYuan) * 100)) } : {}),
        ...(next.hotelKeyword.trim() ? { query: next.hotelKeyword.trim() } : {}),
      });
      const query = '?' + params.toString();
      const data = await apiFetch<{ items: HotelChoice[] }>('/hotels/availability' + query);
      setItems(data.items);
      // 条件写回 URL：刷新/分享可恢复（segment 保留，避免切走餐饮段）。
      setSearchParams(
        {
          ...(segment === 'food' ? { segment: 'food' } : {}),
          checkIn: next.checkIn,
          checkOut: next.checkOut,
          guests: next.guestCount,
          rooms: next.roomCount,
          ...(next.hotelKeyword.trim() ? { q: next.hotelKeyword.trim() } : {}),
          ...(next.roomTypeCode ? { roomType: next.roomTypeCode } : {}),
          ...(Number(next.priceYuan) > 0 ? { priceMax: next.priceYuan } : {}),
          ...(sort !== 'price' ? { sort } : {}),
        },
        { replace: true },
      );
      track(H5_ANALYTICS_EVENT.candidatesPresented, { category: 'hotel', candidateCount: data.items.length });
    } catch {
      setError(t('chat.errorGeneric'));
    } finally {
      setLoading(false);
    }
  };

  // 直接从带条件的 URL 进入（分享/刷新）时自动检索一次；只恢复表单不检索等于空页。
  const didRestoreSearch = useRef(false);
  useEffect(() => {
    if (didRestoreSearch.current || segment !== 'stay') return;
    const cIn = searchParams.get('checkIn');
    const cOut = searchParams.get('checkOut');
    if (!cIn || !cOut) return;
    didRestoreSearch.current = true;
    void search({
      checkIn: cIn,
      checkOut: cOut,
      roomCount: searchParams.get('rooms') ?? undefined,
      guestCount: searchParams.get('guests') ?? undefined,
      roomTypeCode: searchParams.get('roomType') ?? '',
      priceYuan: searchParams.get('priceMax') ?? '',
      hotelKeyword: searchParams.get('q') ?? '',
    });
  }, [segment, searchParams]);

  const loadFood = async (keyword = foodQuery) => {
    setLoading(true);
    setError(null);
    try {
      const suffix =
        '&locale=' +
        locale +
        (keyword.trim() ? '&query=' + encodeURIComponent(keyword.trim()) : '') +
        (foodOpenNow ? '&openNow=true' : '') +
        (foodHalal ? '&halal=true' : '') +
        (foodParking ? '&parkingTag=parking' : '');
      const [restaurantPage, leisurePage, promos] = await Promise.all([
        apiFetch<{ items: FoodMerchant[] }>('/merchants?category=restaurant' + suffix),
        apiFetch<{ items: FoodMerchant[] }>('/merchants?category=leisure' + suffix),
        apiFetch<{ items: PromotionCardData[] }>('/promotions?placement=STAY_LIST_SLOT_3&locale=' + locale),
      ]);
      // 需求：广告位之后依次 3 家餐饮 + 3 家休闲娱乐
      setRestaurants(restaurantPage.items.slice(0, 3));
      setLeisureItems(leisurePage.items.slice(0, 3));
      setFoodAd(promos.items[0] ? { ...promos.items[0], placement: 'STAY_LIST_SLOT_3' } : null);
      // 记住本次筛选条件：点进商家详情再返回时按同一条件重查，别退回默认列表。
      saveStayFoodFilters({ query: keyword, openNow: foodOpenNow, halal: foodHalal, parking: foodParking });
    } catch {
      setError(t('chat.errorGeneric'));
    } finally {
      setLoading(false);
    }
  };

  // 筛选变化后重新拉取（loadFood 读取最新状态；避免点击时闭包拿到旧值）。
  useEffect(() => {
    if (segment === 'food' && restaurants !== null) void loadFood(foodQuery);
  }, [foodOpenNow, foodHalal, foodParking]);

  // 直接以 /stay?segment=food 进入、刷新或从商家详情返回时加载餐饮休闲数据。
  // 有上次的筛选记忆就按原条件重查（结果保持新鲜），没有才用默认条件。
  useEffect(() => {
    if (segment !== 'food' || restaurants !== null) return;
    const stored = loadStayFoodFilters();
    if (stored) {
      setFoodQuery(stored.query);
      setFoodOpenNow(stored.openNow);
      setFoodHalal(stored.halal);
      setFoodParking(stored.parking);
      void loadFood(stored.query);
      return;
    }
    void loadFood(foodQuery);
  }, [segment]);

  const switchSegment = (next: 'stay' | 'food') => {
    setSearchParams(next === 'food' ? { segment: 'food' } : {}, { replace: true });
    if (next === 'food' && restaurants === null) void loadFood(foodQuery);
  };

  /** 酒店级聚合：同商家多房型合并，取最低可订价与最大可售量。 */
  const hotelGroups = useMemo(() => {
    const map = new Map<string, HotelGroup>();
    for (const choice of items ?? []) {
      const existing = map.get(choice.merchantId);
      if (!existing) {
        map.set(choice.merchantId, {
          merchantId: choice.merchantId,
          merchantName: choice.merchantName,
          cheapest: choice,
          roomTypeCount: 1,
          minNightlyFen: choice.nightlyPriceFen,
          maxAvailableRooms: choice.availableRooms,
          hasBreakfast: choice.hasBreakfast === true,
          distanceMeters: choice.distanceMeters ?? null,
          location: choice.location,
        });
        continue;
      }
      existing.roomTypeCount += 1;
      if (choice.nightlyPriceFen < existing.minNightlyFen) {
        existing.minNightlyFen = choice.nightlyPriceFen;
        existing.cheapest = choice;
      }
      existing.maxAvailableRooms = Math.max(existing.maxAvailableRooms, choice.availableRooms);
      existing.hasBreakfast = existing.hasBreakfast || choice.hasBreakfast === true;
    }
    const list = [...map.values()];
    list.sort((left, right) =>
      sort === 'distance'
        ? (left.distanceMeters ?? Number.MAX_SAFE_INTEGER) - (right.distanceMeters ?? Number.MAX_SAFE_INTEGER)
        : left.minNightlyFen - right.minNightlyFen,
    );
    return list.slice(0, 6);
  }, [items, sort]);

  /** 进入酒店详情，带上当前搜索条件（详情页据此初始化日期与人数）。 */
  const goDetail = (merchantId: string): void => {
    navigate(
      '/hotels/' +
        merchantId +
        '?' +
        new URLSearchParams({ checkIn, checkOut, roomCount, guestCount }).toString(),
    );
  };

  // 搜索后某类没有结果时整块隐藏；两类都空才显示统一空态。
  const hasRestaurants = (restaurants?.length ?? 0) > 0;
  const hasLeisure = (leisureItems?.length ?? 0) > 0;
  const foodAllEmpty = restaurants !== null && leisureItems !== null && !hasRestaurants && !hasLeisure;

  const openFoodAd = (promotion: PromotionCardData): void => {
    if (promotion.targetType === 'external_url' && promotion.targetValue.startsWith('https://')) {
      window.location.href = promotion.targetValue;
    } else if (promotion.targetType === 'app_target') {
      navigate(promotion.targetValue);
    }
  };

  const renderFoodList = (list: FoodMerchant[] | null, testId: string) => {
    if (list === null) return loading ? <SkeletonList count={3} /> : null;
    // 空分类由外层整体隐藏（只展示有结果的区块），这里不再单独渲染空态。
    if (list.length === 0) return null;
    return (
      <ul className="ktt-list" data-testid={testId}>
        {list.map((m) => (
          <li key={m.merchantId} style={{ position: 'relative' }}>
            <div className="card food-card" data-testid={'food-card-' + m.merchantId}>
              <button
                type="button"
                aria-label={m.displayName}
                onClick={() => navigate('/merchants/' + m.merchantId)}
                style={{
                  position: 'absolute',
                  inset: 0,
                  zIndex: 1,
                  border: 0,
                  background: 'transparent',
                  cursor: 'pointer',
                }}
              />
              <span className="ph ph-56" aria-hidden="true">
                <span>{m.displayName}</span>
              </span>
              <div className="col flex1">
                <span className="strong-12">{m.displayName}</span>
                <span className="meta-9">{shortAddress(m.addressText)}</span>
                <span className="meta-9">
                  {m.openNow === null || m.openNow === undefined
                    ? t('merchant.hoursUnknown')
                    : m.openNow
                      ? t('merchant.openNow')
                      : t('merchant.closedNow')}
                  {m.avgPriceFen !== null && m.avgPriceFen !== undefined
                    ? ' · ' + t('merchant.avgPrice') + ' ¥' + (m.avgPriceFen / 100).toFixed(0)
                    : ''}
                </span>
              </div>
              {m.longitude !== null && m.latitude !== null ? (
                <button
                  type="button"
                  className="call-btn"
                  aria-label={t('map.navigate')}
                  style={{ position: 'relative', zIndex: 2 }}
                  onClick={(event) => {
                    event.stopPropagation();
                    openNavigationForItem({ id: m.merchantId, merchantId: m.merchantId, name: m.displayName, latitude: m.latitude as number, longitude: m.longitude as number, addressText: m.addressText });
                  }}
                >
                  <Icon name="pin" size={16} />
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    );
  };

  return (
    <AppShell active="stay" testId="stay-page">
      <div className="page-head">
        <div className="col">
          <h1 className="page-title">{t('nav.stay')}</h1>
          <span className="page-sub">{t('cards.hotel.desc')}</span>
        </div>
        <LocaleSwitcher
          locales={SUPPORTED_LOCALES.map((value) => ({ value, label: t('locale.' + value) }))}
          current={locale}
          onChange={(next) => change(next as typeof locale)}
        />
      </div>

      {orderId ? <OrderStatusCard orderId={orderId} type="hotel" /> : null}

      <div className="segmented">
        <button type="button" className={segment === 'stay' ? 'seg is-active' : 'seg'} onClick={() => switchSegment('stay')}>
          {t('cards.hotel.title')}
        </button>
        <button type="button" className={segment === 'food' ? 'seg is-active' : 'seg'} onClick={() => switchSegment('food')}>
          {t('home.service.foodLeisure')}
        </button>
      </div>

      {segment === 'stay' ? (
        <>
          <div className="bx-form" data-testid="stay-form">
            <Field
              label={t('hotel.keywordLabel')}
              value={hotelKeyword}
              onChange={setHotelKeyword}
              testId="hotel-keyword"
            />
            <div className="row-gap10">
              <div className="flex1">
                <Field label={t('hotel.checkIn')} value={checkIn} type="date" onChange={setCheckIn} testId="hotel-checkin" />
              </div>
              <div className="flex1">
                <Field label={t('hotel.checkOut')} value={checkOut} type="date" onChange={setCheckOut} testId="hotel-checkout" />
              </div>
            </div>
            <div className="row-gap10">
              <div className="flex1">
                <Field label={t('hotel.guestCount')} value={guestCount} type="number" min="1" onChange={setGuestCount} testId="hotel-guests" />
              </div>
              <div className="flex1">
                <Field label={t('hotel.roomCount')} value={roomCount} type="number" min="1" onChange={setRoomCount} testId="hotel-rooms" />
              </div>
            </div>
            <div className="row-gap10">
              <div className="flex1">
                <label className="ktt-field">
                  <span>{t('hotel.roomTypeLabel')}</span>
                  <select className="bx-select" value={roomTypeCode} onChange={(event) => setRoomTypeCode(event.target.value)} data-testid="hotel-room-type">
                    {ROOM_TYPE_OPTIONS.map((option) => (
                      <option key={option.code || 'all'} value={option.code}>
                        {t(option.labelKey)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="flex1">
                <Field label={t('hotel.priceMaxLabel')} value={priceYuan} type="number" min="0" onChange={setPriceYuan} testId="hotel-price-max" />
              </div>
            </div>
            <button type="button" className="primary-btn" data-testid="hotel-search" disabled={loading} onClick={() => void search()}>
              {loading ? t('hotel.loading') : t('hotel.search')}
            </button>
          </div>

          <div className="trust-strip">
            <Icon name="shield" size={14} />
            <span>{t('hotel.trust')}</span>
          </div>

          {error ? <p className="ktt-notice">{error}</p> : null}
          {items && items.length === 0 ? (
            <div className="ktt-notice" data-testid="hotel-empty-notice">
              <span>
                {roomTypeCode || Number(priceYuan) > 0 || hotelKeyword.trim()
                  ? t('hotel.emptyFiltered')
                  : t('hotel.empty')}
              </span>
              {roomTypeCode || Number(priceYuan) > 0 || hotelKeyword.trim() ? (
                <button
                  type="button"
                  className="qchip"
                  style={{ marginLeft: 8 }}
                  data-testid="hotel-clear-filter"
                  onClick={() => {
                    setRoomTypeCode('');
                    setPriceYuan('');
                    setHotelKeyword('');
                  }}
                >
                  {t('hotel.clearFilter')}
                </button>
              ) : null}
            </div>
          ) : null}

          {hotelGroups.length > 0 ? (
            <div className="row-between" data-testid="hotel-sort-bar">
              <span className="meta-9">{hotelGroups.length} {t('hotel.hotelsFound')}</span>
              <select
                className="bx-select"
                style={{ width: 'auto' }}
                value={sort}
                aria-label={t('hotel.sortLabel')}
                onChange={(event) => setSort(event.target.value === 'distance' ? 'distance' : 'price')}
                data-testid="hotel-sort"
              >
                <option value="price">{t('hotel.sortPrice')}</option>
                <option value="distance">{t('hotel.sortDistance')}</option>
              </select>
            </div>
          ) : null}

          {hotelGroups.length > 0 ? (
            <ul className="ktt-list" data-testid="hotel-results">
              {hotelGroups.map((group) => (
                <li key={group.merchantId}>
                  <div className="card hotel-card">
                    <button
                      type="button"
                      id={'hotel-card-' + group.merchantId}
                      className="hotel-card__main"
                      data-testid={'hotel-card-' + group.merchantId}
                      style={{ cursor: 'pointer' }}
                      onClick={() => goDetail(group.merchantId)}
                    >
                      <span className="ph ph-86" aria-hidden="true">
                        <span>{group.merchantName}</span>
                      </span>
                      <span className="col flex1">
                        <span className="strong-13">{group.merchantName}</span>
                        <span className="meta-9">
                          {group.roomTypeCount} {t('hotel.roomTypeCount')}
                          {group.hasBreakfast ? ' · ' + t('hotel.mealBreakfast') : ''}
                          {group.distanceMeters !== null ? ' · ' + Math.round(group.distanceMeters) + 'm' : ''}
                        </span>
                        <span className="price-row">
                          <span className="price">
                            ¥{(group.minNightlyFen / 100).toFixed(2)}
                            <span className="unit">/{t('hotel.perNight')}</span>
                          </span>
                          <span className="meta-9">{t('hotel.priceFrom')}</span>
                        </span>
                      </span>
                    </button>
                    <div className="bx-card-actions">
                      <Button
                        size="sm"
                        testId={'hotel-detail-' + group.merchantId}
                        onClick={() => goDetail(group.merchantId)}
                      >
                        {t('hotel.viewRooms')}
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <>
          <div className="stay-search" data-testid="food-search-box">
            <Icon name="search" size={15} />
            <input className="stay-search__input" aria-label={t('food.searchPlaceholder')} placeholder={t('food.searchPlaceholder')} value={foodQuery} onChange={(event) => setFoodQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void loadFood(foodQuery); }} data-testid="food-search-input" />
            <button type="button" className="ss-go" data-testid="food-search-btn" onClick={() => void loadFood(foodQuery)}>{t('food.search')}</button>
          </div>

          <div className="row-gap10" style={{ flexWrap: 'wrap' }} data-testid="food-filters">
            {[
              { active: foodOpenNow, label: t('merchant.openNow'), toggle: () => setFoodOpenNow((value) => !value) },
              { active: foodHalal, label: t('hotel.tagHalal'), toggle: () => setFoodHalal((value) => !value) },
              { active: foodParking, label: t('hotel.tagParking'), toggle: () => setFoodParking((value) => !value) },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                className="qchip"
                aria-pressed={item.active}
                style={{ opacity: item.active ? 1 : 0.6 }}
                onClick={item.toggle}
              >
                {item.label}
              </button>
            ))}
          </div>

          {foodAllEmpty ? (
            <EmptyState message={t('food.noMatch')} testId="food-empty" />
          ) : (
            <>
              {hasRestaurants ? (
                <>
                  <div className="row-between section-head">
                    <span className="section-title sm">{t('food.sectionRestaurant')}</span>
                  </div>
                  {renderFoodList(restaurants, 'food-restaurants')}
                </>
              ) : null}

              {foodAd && (hasRestaurants || hasLeisure) ? (
                <PromotionCard promotion={foodAd} placement="STAY_LIST_SLOT_3" onOpen={openFoodAd} testId="food-ad" />
              ) : null}

              {hasLeisure ? (
                <>
                  <div className="row-between section-head">
                    <span className="section-title sm">{t('food.sectionLeisure')}</span>
                  </div>
                  {renderFoodList(leisureItems, 'food-leisure')}
                </>
              ) : null}
            </>
          )}
        </>
      )}
    </AppShell>
  );
}
