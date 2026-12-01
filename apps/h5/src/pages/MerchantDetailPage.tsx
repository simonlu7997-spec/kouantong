/**
 * @ktt/h5 / pages / MerchantDetailPage —— 餐饮/休闲商家详情（V2 卡片版式）。
 *
 * 数据：GET /merchants/:id?locale
 * 版式：与商品详情一致（编号卡片 + 固定底部动作栏），10 个模块始终显示，无数据给空态。
 * 边界：只做展示，不含券/团购/支付/下单；住宿类目转 /hotels/:id。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useLocale } from '../lib/i18n.ts';
import { apiFetch, ensureAnonymousSession } from '../lib/api.ts';
import { AppShell } from '../components/AppShell.tsx';
import { DetailSection } from '../components/DetailSection.tsx';
import { Icon } from '../components/Icon.tsx';
import { AdviceCard } from '../components/AdviceCard.tsx';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { loadAdviceContext, saveAdviceContext, type AdviceContext } from '../lib/advice-context.ts';
import { openNavigationForItem } from '../lib/navigation.ts';

interface Offering {
  offeringId: string;
  offeringType: string;
  name: string;
  description: string | null;
  priceFen: number | null;
  status: string;
  sortOrder: number;
  categoryId?: string | null;
}

interface BusinessHour {
  weekday: number;
  isClosed: boolean;
  openTime: string | null;
  closeTime: string | null;
}

interface SpecialHour {
  date: string;
  isClosed: boolean;
  openTime: string | null;
  closeTime: string | null;
  note: string | null;
}

interface MenuCategory {
  categoryId: string;
  name: string;
  sortOrder: number;
}

interface MerchantDetailData {
  merchant: {
    merchantId: string;
    category: string;
    categoryCode: string | null;
    displayName: string;
    summary: string;
    addressText: string;
    longitude: number | null;
    latitude: number | null;
    halal: boolean;
    parkingTags: string[];
    featureTags: string[];
    supportsKazakh: boolean;
    supportsRussian: boolean;
    openNow: boolean | null;
    avgPriceFen: number | null;
    coverUrl?: string | null;
    ratingAvg?: number | null;
    reviewCount?: number;
  };
  offerings: Offering[];
  images?: string[];
  facilities?: string[];
  businessHours?: BusinessHour[];
  specialHours?: SpecialHour[];
  menuCategories?: MenuCategory[];
  contactPhonePublic?: string;
  gallery?: Array<{ url: string; sceneType: string; caption: string | null }>;
  detailProfile?: {
    originalName: string;
    translatedName: string | null;
    translationStatus: 'human' | 'machine_draft' | 'fallback_zh';
    hardConditions: {
      halalLevel: 'certified' | 'self_declared' | 'pending' | 'non_halal';
      largeTableCapacity: number | null;
      russianMenuState: 'yes' | 'no' | 'partial' | 'unknown';
      cardPaymentState: 'yes' | 'no' | 'partial' | 'unknown';
    };
    metrics: {
      pricePerPersonFen: number | null;
      driveMinutesFromOrigin: number | null;
      openState: 'open' | 'closed' | 'closing_soon' | 'unknown';
      closesAt: string | null;
      metricsVerifiedAt: string | null;
    };
    routeHint: string | null;
    checkoutDisclosure: { driverServiceFeeFen: 0; payAtStore: boolean; text: string };
    facilities: string[];
    reviewsSummary: { average: number | null; sampleCount: number; sourceLabel: string };
  };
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

function yuan(fen: number): string {
  return '¥' + (fen / 100).toFixed(fen % 100 === 0 ? 0 : 2);
}

export function MerchantDetailPage() {
  const { merchantId } = useParams();
  const { locale, t } = useLocale();
  const navigate = useNavigate();
  const [data, setData] = useState<MerchantDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [rideRequesting, setRideRequesting] = useState(false);
  const [heroIndex, setHeroIndex] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [advicePrefs, setAdvicePrefs] = useState<AdviceContext>(() => loadAdviceContext());
  const [advice, setAdvice] = useState<{ lines: string[] } | null>(null);

  const updatePrefs = (patch: Partial<AdviceContext>): void => {
    setAdvicePrefs((prev) => {
      const next = { ...prev, ...patch };
      saveAdviceContext(next);
      return next;
    });
  };

  const load = useCallback(async (): Promise<void> => {
    if (!merchantId) return;
    setLoading(true);
    setError(null);
    try {
      await ensureAnonymousSession(locale);
      const detail = await apiFetch<MerchantDetailData>('/merchants/' + merchantId + '?locale=' + locale);
      if (detail.merchant.category === 'hotel') {
        navigate('/hotels/' + merchantId, { replace: true });
        return;
      }
      setData(detail);
    } catch {
      setError('merchant.detailNotFound');
    } finally {
      setLoading(false);
    }
  }, [merchantId, locale, navigate]);

  useEffect(() => {
    void load();
  }, [load]);

  // 小二哥建议：优先统一接口（灰度命中返回模型文案），失败回退规则接口。
  useEffect(() => {
    const merchant = data?.merchant;
    const items = data?.offerings ?? [];
    if (!merchant || merchant.category === 'hotel') {
      setAdvice(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const personalized = await apiFetch<{ text: string; mode: string }>('/advice:personalize', {
          method: 'POST',
          body: {
            target: { type: 'merchant', id: merchant.merchantId },
            locale,
            context: { headcount: advicePrefs.partySize, ...(advicePrefs.budgetFen ? { budgetFen: advicePrefs.budgetFen } : {}) },
          },
        });
        const text = (personalized?.text ?? '').trim();
        if (!cancelled && text.length > 0) {
          setAdvice({ lines: [text] });
          return;
        }
      } catch {
        // 回退到规则接口
      }
      try {
        const res = await apiFetch<{ suggestionText: string; suggestedOfferingIds: string[]; degraded: boolean }>(
          '/merchants/' + merchant.merchantId + '/recommendations:preview',
          {
            method: 'POST',
            body: { locale, headcount: advicePrefs.partySize, budgetFen: advicePrefs.budgetFen, tasteTags: [] },
          },
        );
        if (cancelled) return;
        const picked = res.suggestedOfferingIds
          .map((id) => items.find((item) => item.offeringId === id))
          .filter((item): item is Offering => item !== undefined);
        if (picked.length === 0) {
          setAdvice(null);
          return;
        }
        const total = picked.reduce((sum, item) => sum + (item.priceFen ?? 0), 0);
        const perHeadFen = Math.round(total / advicePrefs.partySize);
        setAdvice({
          lines: [
            t('detail.advice.merchant.dishes', {
              count: String(picked.length),
              perHead: (perHeadFen / 100).toFixed(0),
              party: String(advicePrefs.partySize),
            }),
            picked.map((item) => item.name).slice(0, 3).join(' · '),
          ],
        });
      } catch {
        if (!cancelled) setAdvice(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data?.merchant, data?.offerings, locale, advicePrefs]);

  const m = data?.merchant;
  const images = data?.images ?? [];
  const galleryItems: Array<{ url: string; caption: string | null }> =
    data?.gallery && data.gallery.length > 0
      ? data.gallery.map((item) => ({ url: item.url, caption: item.caption }))
      : images.map((url) => ({ url, caption: null }));
  const heroImages = galleryItems.slice(0, 3);
  const profile = data?.detailProfile;
  const facilities = data?.facilities ?? [];
  const hours = data?.businessHours ?? [];
  const specialHours = data?.specialHours ?? [];
  const offerings = data?.offerings ?? [];
  const menuCategories = data?.menuCategories ?? [];

  // 主图轮播：最多 3 张，4 秒切换。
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

  const today = new Date();
  const todayIso = today.toISOString().slice(0, 10);
  const todaySpecial = specialHours.find((row) => row.date === todayIso) ?? null;
  const todayHour = hours.find((row) => row.weekday === today.getUTCDay()) ?? null;
  const todayLabel = (() => {
    if (todaySpecial) {
      return todaySpecial.isClosed
        ? t('merchant.closedToday')
        : (todaySpecial.openTime ?? '') + '–' + (todaySpecial.closeTime ?? '');
    }
    if (!todayHour) return t('merchant.hoursUnknown');
    return todayHour.isClosed ? t('merchant.closedToday') : (todayHour.openTime ?? '') + '–' + (todayHour.closeTime ?? '');
  })();

  const groupedOfferings = useMemo(() => {
    const categoryOrder = new Map<string, number>();
    const categoryName = new Map<string, string>();
    for (const category of menuCategories) {
      categoryOrder.set(category.categoryId, category.sortOrder);
      categoryName.set(category.categoryId, category.name);
    }
    const groups = new Map<string, { name: string; items: Offering[] }>();
    for (const item of offerings) {
      const key = item.categoryId ?? '';
      const group = groups.get(key) ?? { name: categoryName.get(key) ?? t('merchant.menu'), items: [] };
      group.items.push(item);
      groups.set(key, group);
    }
    for (const group of groups.values()) group.items.sort((a, b) => a.sortOrder - b.sortOrder);
    return [...groups.entries()]
      .sort(([left], [right]) => (categoryOrder.get(left) ?? 9999) - (categoryOrder.get(right) ?? 9999))
      .map(([, group]) => group);
  }, [offerings, menuCategories, t]);

  /** 04 推荐位：餐饮=推荐菜品，休闲=推荐项目；最多 12 项，点开看全部。 */
  const isRestaurant = m?.category === 'restaurant';
  const allItems = groupedOfferings.flatMap((group) => group.items);
  const recommendItems = allItems.slice(0, 12);
  const recommendTitle = isRestaurant ? t('merchant.recommend.dishes') : t('merchant.recommend.items');

  const ratingText = m?.ratingAvg !== null && m?.ratingAvg !== undefined ? '★ ' + m.ratingAvg.toFixed(1) : '';
  const tags = m
    ? [
        ...(m.halal ? [t('hotel.tagHalal')] : []),
        ...(m.parkingTags.length > 0 ? [t('hotel.tagParking')] : []),
        ...(m.supportsKazakh ? [t('hotel.tagKazakh')] : []),
        ...(m.supportsRussian ? [t('hotel.tagRussian')] : []),
        ...m.featureTags.slice(0, 4),
      ]
    : [];
  const openStateLabel = (state: 'open' | 'closed' | 'closing_soon' | 'unknown'): string =>
    state === 'open'
      ? t('merchant.openNow')
      : state === 'closed'
        ? t('merchant.closedNow')
        : state === 'closing_soon'
          ? t('detail.merchant.state.closing_soon')
          : t('merchant.hoursUnknown');
  const categoryKey =
    m?.category === 'restaurant'
      ? 'merchant.category.restaurant'
      : m?.category === 'leisure'
        ? 'merchant.category.leisure'
        : 'merchant.category.other';

  const requestRide = (): void => {
    if (!m) return;
    const destination = m.displayName + (m.addressText ? '（' + m.addressText + '）' : '');
    const go = (originLat?: number, originLng?: number): void => {
      const params = new URLSearchParams({ origin: t('ride.myLocation'), destination });
      if (originLat !== undefined && originLng !== undefined) {
        params.set('originLat', String(originLat));
        params.set('originLng', String(originLng));
      }
      if (m.latitude !== null && m.longitude !== null) {
        params.set('destinationLat', String(m.latitude));
        params.set('destinationLng', String(m.longitude));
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

  const navigateToMerchant = (): void => {
    if (!m) return;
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
  };

  return (
    <AppShell
      active="stay"
      testId="merchant-detail"
      footer={
        m ? (
          <div className="merchant-action-row" data-testid="merchant-action-bar">
            {data?.contactPhonePublic ? (
              <a
                className="merchant-action-btn"
                data-testid="merchant-action-call"
                href={'tel:' + data.contactPhonePublic}
                aria-label={t('merchant.call')}
              >
                <Icon name="phone" size={18} />
                <span>{t('merchant.call')}</span>
              </a>
            ) : null}
            <button
              type="button"
              className="merchant-action-btn"
              data-testid="merchant-action-navigate"
              onClick={navigateToMerchant}
            >
              <Icon name="pin" size={18} />
              <span>{t('detail.hotel.m10.navigate')}</span>
            </button>
            <button
              type="button"
              className="merchant-action-btn merchant-action-btn--primary"
              data-testid="merchant-action-ride"
              disabled={rideRequesting}
              onClick={requestRide}
            >
              <Icon name="ride" size={18} />
              <span>{rideRequesting ? t('merchant.rideLocating') : t('merchant.requestRide')}</span>
            </button>
          </div>
        ) : null
      }
    >
      <div className="page-head">
        <div className="row-gap10 align-center">
          <button type="button" className="round-btn round-btn--back" aria-label={t('common.back')} onClick={() => navigate(-1)}>
            <Icon name="back" size={17} />
          </button>
          <h1 className="page-title">{m?.displayName ?? t('merchant.detail')}</h1>
        </div>
      </div>

      {loading ? <p className="ktt-notice">{t('order.loading')}</p> : null}
      {!data && error ? <p className="ktt-notice">{t(error)}</p> : null}

      {m ? (
        <div className="pd-page">
          {/* 01 商家主图 */}
          <DetailSection no="01" title={t('merchant.section.gallery')} testId="merchant-gallery">
            <div className="pd-hero pd-hero--compact">
              {heroImages.length > 0 ? (
                <img
                  src={heroImages[heroIndex % heroImages.length]?.url}
                  alt={heroImages[heroIndex % heroImages.length]?.caption ?? m.displayName}
                  onClick={() => setGalleryOpen(true)}
                  style={{ cursor: 'zoom-in' }}
                />
              ) : (
                <div className="pd-hero--empty" data-testid="merchant-gallery-empty">
                  {t('merchant.gallery.empty')}
                </div>
              )}
            </div>
            {heroImages.length > 1 ? (
              <div className="pd-dots" data-testid="merchant-gallery-dots">
                {heroImages.map((item, index) => (
                  <button
                    key={item.url + String(index)}
                    type="button"
                    className={index === heroIndex ? 'pd-dot is-active' : 'pd-dot'}
                    aria-label={'image ' + String(index + 1)}
                    onClick={() => setHeroIndex(index)}
                  />
                ))}
              </div>
            ) : null}
          </DetailSection>

          {/* 02 商家信息：名称 + 评分 + 品类（对齐豆包商详头部排布） */}
          <DetailSection no="02" title={t('merchant.section.info')}>
            <span className="merchant-name">{m.displayName}</span>
            {profile?.translatedName ? (
              <span className="pd-price-sub" data-testid="merchant-translated-name">
                {profile.translatedName}
              </span>
            ) : null}
            <div className="merchant-headline" data-testid="merchant-rating">
              <span className="merchant-score">{ratingText || t('hotel.noRating')}</span>
              <span className="pd-badge">{t(categoryKey)}</span>
            </div>
            {tags.length > 0 ? <span className="pd-price-sub">{tags.join(' · ')}</span> : null}
          </DetailSection>

          {/* 03 人均与距离：豆包式信息条（人均 / 距离 / 营业中·营业时间） */}
          <DetailSection no="03" title={t('merchant.section.metrics')} testId="merchant-metrics">
            {profile ? (
              <>
                <div className="merchant-facts">
                  <div className="merchant-fact">
                    <span className="pd-price-sub">{t('detail.merchant.metrics.per_person')}</span>
                    <span className="merchant-fact-value">
                      {profile.metrics.pricePerPersonFen !== null ? yuan(profile.metrics.pricePerPersonFen) : '¥50'}
                    </span>
                  </div>
                  <div className="merchant-fact">
                    <span className="pd-price-sub">{t('detail.merchant.metrics.drive')}</span>
                    <span className="merchant-fact-value">
                      {profile.metrics.driveMinutesFromOrigin !== null
                        ? String(profile.metrics.driveMinutesFromOrigin) + t('detail.merchant.unit.minutes')
                        : t('detail.merchant.state.unknown')}
                    </span>
                  </div>
                </div>
                <div className="merchant-status" data-testid="merchant-open-status">
                  <span className={profile.metrics.openState === 'open' ? 'dot dot--open' : 'dot dot--closed'} aria-hidden="true" />
                  <span className="merchant-status-label">{openStateLabel(profile.metrics.openState)}</span>
                  <span className="pd-price-sub">
                    {t('merchant.hoursTitle')}：{todayLabel}
                  </span>
                </div>
              </>
            ) : (
              <div className="pd-empty">{t('merchant.metrics.empty')}</div>
            )}
          </DetailSection>

          {/* 04 推荐菜品 / 推荐项目：3 图轮播 + 最多 12 项 */}
          <DetailSection no="04" title={recommendTitle} testId="merchant-recommend">
            <div className="pd-hero pd-hero--compact">
              {heroImages.length > 0 ? (
                <img
                  src={heroImages[heroIndex % heroImages.length]?.url}
                  alt={heroImages[heroIndex % heroImages.length]?.caption ?? m.displayName}
                />
              ) : (
                <div className="pd-hero--empty">{t('merchant.gallery.empty')}</div>
              )}
            </div>
            {heroImages.length > 1 ? (
              <div className="pd-dots" data-testid="merchant-recommend-dots">
                {heroImages.map((item, index) => (
                  <button
                    key={item.url + String(index)}
                    type="button"
                    className={index === heroIndex ? 'pd-dot is-active' : 'pd-dot'}
                    aria-label={'image ' + String(index + 1)}
                    onClick={() => setHeroIndex(index)}
                  />
                ))}
              </div>
            ) : null}
            {recommendItems.length === 0 ? (
              <div className="pd-empty" data-testid="merchant-recommend-empty">
                {t('merchant.menuEmpty')}
              </div>
            ) : (
              <div className="col" style={{ gap: 4 }}>
                {recommendItems.map((item) => (
                  <div key={item.offeringId} className="pd-row">
                    <span>{item.name}</span>
                    <span>{item.priceFen === null ? t('merchant.priceUnknown') : yuan(item.priceFen)}</span>
                  </div>
                ))}
              </div>
            )}
            {allItems.length > 0 ? (
              <button
                type="button"
                className="qchip"
                style={{ alignSelf: 'flex-start' }}
                data-testid="merchant-recommend-all"
                onClick={() => setMenuOpen(true)}
              >
                {t('merchant.recommend.view_all', { count: String(allItems.length) })}
              </button>
            ) : null}
          </DetailSection>

          {/* 05 小二哥说 */}
          <DetailSection no="05" title={t('merchant.section.advice')} testId="merchant-recommendation">
            <div className="advice-controls" data-testid="merchant-advice-controls">
              <span className="meta-9">{t('detail.advice.controls.party')}</span>
              <button
                type="button"
                className="qchip"
                aria-label={t('detail.advice.controls.party') + ' -1'}
                onClick={() => updatePrefs({ partySize: Math.max(1, advicePrefs.partySize - 1) })}
              >
                −
              </button>
              <span className="strong-11" data-testid="advice-party-size">
                {advicePrefs.partySize}
              </span>
              <button
                type="button"
                className="qchip"
                aria-label={t('detail.advice.controls.party') + ' +1'}
                onClick={() => updatePrefs({ partySize: Math.min(20, advicePrefs.partySize + 1) })}
              >
                +
              </button>
              <span className="meta-9">{t('detail.advice.controls.budget')}</span>
              {[null, 10000, 20000, 30000].map((budget) => (
                <button
                  key={String(budget)}
                  type="button"
                  className="qchip"
                  aria-pressed={advicePrefs.budgetFen === budget}
                  onClick={() => updatePrefs({ budgetFen: budget })}
                >
                  {budget === null ? t('detail.advice.budget.any') : '¥' + budget / 100}
                </button>
              ))}
            </div>
            {advice ? (
              <AdviceCard testId="merchant-advice-card" lines={advice.lines} />
            ) : (
              <div className="pd-empty">{t('merchant.advice.empty')}</div>
            )}
          </DetailSection>

          {/* 06 客户评价 */}
          <DetailSection no="06" title={t('merchant.section.reviews')} testId="merchant-reviews">
            {profile && profile.reviewsSummary.sampleCount > 0 ? (
              <>
                <div className="pd-row">
                  <span>{t('hotel.reviews')}</span>
                  <span>
                    {profile.reviewsSummary.average !== null ? '★ ' + profile.reviewsSummary.average.toFixed(1) + ' · ' : ''}
                    {String(profile.reviewsSummary.sampleCount)}
                  </span>
                </div>
                <span className="pd-price-sub">
                  {t('detail.merchant.reviews.source')} {String(profile.reviewsSummary.sampleCount)}
                </span>
              </>
            ) : (
              <div className="pd-empty" data-testid="merchant-reviews-empty">
                {t('merchant.reviews.empty')}
              </div>
            )}
          </DetailSection>

          {/* 07 设施 */}
          <DetailSection no="07" title={t('merchant.section.facilities')} testId="merchant-facilities">
            {facilities.length > 0 ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {facilities.map((code) => (
                  <span key={code} className="qchip" style={{ fontSize: 11 }}>
                    {FACILITY_LABEL[code] ?? code}
                  </span>
                ))}
              </div>
            ) : (
              <div className="pd-empty">{t('merchant.facilities.empty')}</div>
            )}
          </DetailSection>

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
      <BottomSheet
        open={menuOpen}
        title={recommendTitle}
        onClose={() => setMenuOpen(false)}
        testId="merchant-menu-sheet"
      >
        {groupedOfferings.length === 0 ? (
          <div className="pd-empty">{t('merchant.menuEmpty')}</div>
        ) : (
          <div className="col" style={{ gap: 10 }}>
            {groupedOfferings.map((group) => (
              <div key={group.name} className="col" style={{ gap: 4 }}>
                <span className="pd-price-sub">{group.name}</span>
                {group.items.map((item) => (
                  <div key={item.offeringId} className="pd-row" data-testid="menu-sheet-item">
                    <span>{item.name}</span>
                    <span>{item.priceFen === null ? t('merchant.priceUnknown') : yuan(item.priceFen)}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </BottomSheet>
    </AppShell>
  );
}
