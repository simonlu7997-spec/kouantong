/**
 * @ktt/h5 / pages / ProductDetailPage —— 代搜商品详情（ARCH_SPEC-detail-pages-v1）。
 *
 * 数据：GET /products/:id?locale
 * 版式：10 个模块固定展示（无数据时给明确空态），底部「帮我下单」固定在五宫格之上。
 * 边界：只做展示与下单入口，不含购物车。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Button } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { budgetFit, loadAdviceContext } from '../lib/advice-context.ts';
import { ApiError, apiFetch, ensureAnonymousSession, newIdempotencyKey } from '../lib/api.ts';
import { AppShell } from '../components/AppShell.tsx';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { DetailSection } from '../components/DetailSection.tsx';
import { Icon } from '../components/Icon.tsx';

/** 与后端 packages/domain-shopping/src/domain/fees.ts 的 SHOPPING_SERVICE_FEE_RATE 保持一致。 */
const SHOPPING_SERVICE_FEE_RATE = 0.1;

interface ProductDetailData {
  productId: string;
  originalTitle: string;
  translatedTitle: string | null;
  translationStatus: 'human' | 'machine_draft' | 'fallback_zh';
  media: Array<{ url: string; sceneType: string; authorizationStatus: string; caption: string | null }>;
  /** 有商家报价时为报价详情；目录商品（无报价）为 null。 */
  quote: {
    goodsFen: number;
    freightFen: number;
    serviceFeeFen: number;
    totalFen: number;
    currency: 'CNY';
    generatedAt: string;
    expiresAt: string;
  } | null;
  /** 官方商品页地址（用于「去查看详情」）。 */
  sourceUrl?: string | null;
  /** 无报价原因：missing=目录商品本来没有报价；expired=商家报价已过期。 */
  quoteState?: 'missing' | 'expired';
  /** 目录商品降级信息：官方价 + 官方购买链接。 */
  catalog?: {
    mode: 'external';
    platform: string;
    priceFen: number;
    purchaseUrl: string;
    /** 官方现价（分） */
    originalPriceFen?: number | null;
    /** 官方最低价（分） */
    lowestPriceFen?: number | null;
    /** 券后最低价（分） */
    lowestCouponPriceFen?: number | null;
  } | null;
  /** 官方优惠券（京东提供领券链接） */
  coupons?: Array<{ discountFen: number; quotaFen: number; link: string | null; endAt: number | null }>;
  /** 官方店铺信息 */
  shop?: { name: string | null; level: number | null } | null;
  /** 品牌名 */
  brand?: string | null;
  /** 三级类目路径 */
  categoryPath?: string[];
  /** 30 天销量 */
  sales30d?: number | null;
  /** 图文详情长图（京东大字段 detailImages） */
  detailImages?: string[];
  /** 商品参数（京东大字段 propGroups 解析） */
  params?: Array<{ name: string; value: string }>;
  recommendation: { reasonText: string; factTags: string[]; degraded: boolean };
  delivery: {
    daysMin: number | null;
    daysMax: number | null;
    pointType: 'hotel_frontdesk' | 'cooperation_zone_point' | 'unknown';
    note: string;
  };
  skus: Array<{
    skuId: string;
    label: string;
    plainHint: string | null;
    priceFen: number;
    stockState: 'available' | 'low' | 'unavailable' | 'unknown';
  }>;
  attributes: Array<{ code: string; name: string; value: string; unit: string | null }>;
  disclosures: Array<{ code: string; text: string; requiredAck: boolean }>;
  reviewsSummary: {
    average: number | null;
    sampleCount: number;
    sourceLabel: string;
    /** 官方平台好评率（0–100）；无商家评价时可能为 null。 */
    goodRate?: number | null;
  };
  actions: string[];
}

interface SupplierOption {
  merchantId: string;
  displayName: string;
  addressText: string;
}

function yuan(fen: number): string {
  return '¥' + (fen / 100).toFixed(fen % 100 === 0 ? 0 : 2);
}

export function ProductDetailPage() {
  const { productId } = useParams();
  const { locale, t } = useLocale();
  const navigate = useNavigate();
  const [data, setData] = useState<ProductDetailData | null>(null);
  const [ordering, setOrdering] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [picker, setPicker] = useState<{
    requestId: string;
    quoteId: string;
    suppliers: SupplierOption[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSkuId, setSelectedSkuId] = useState<string | null>(null);
  const [disclosureOpen, setDisclosureOpen] = useState(false);
  const [heroIndex, setHeroIndex] = useState(0);
  /** 提货点＝代收服务商：交付模块里直接选，下单时带上。 */
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [pickupId, setPickupId] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (!productId) return;
    setLoading(true);
    setError(null);
    try {
      await ensureAnonymousSession(locale);
      const detail = await apiFetch<ProductDetailData>('/products/' + productId + '?locale=' + locale);
      setData(detail);
    } catch (err) {
      // 不要把任何失败都当成「商品不存在」：报价缺失是 409，商品不存在才是 404。
      const code = err instanceof ApiError ? err.code : '';
      if (code === 'KTT_2101' || code === 'KTT_2102') {
        setError('detail.product.quoteUnavailable');
      } else if (code === 'KTT_1003') {
        setError('detail.product.notFound');
      } else {
        setError('detail.product.loadFailed');
      }
    } finally {
      setLoading(false);
    }
  }, [productId, locale]);

  useEffect(() => {
    void load();
  }, [load]);

  // 主图轮播：最多 3 张，4 秒切换一次；只有一张时不跑定时器。
  const heroImages = useMemo(() => (data?.media ?? []).slice(0, 8), [data?.media]);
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

  // 提货点候选：可用的代收（代搜）服务商，默认选第一家。
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiFetch<{ items: SupplierOption[] }>('/shopping/fulfillers?locale=' + locale);
        if (cancelled) return;
        const items = res.items ?? [];
        setSuppliers(items);
        setPickupId((current) => current ?? items[0]?.merchantId ?? null);
      } catch {
        if (!cancelled) setSuppliers([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedSupplier = useMemo(
    () => suppliers.find((supplier) => supplier.merchantId === pickupId) ?? null,
    [suppliers, pickupId],
  );

  const selectedSku = useMemo(
    () => data?.skus.find((sku) => sku.skuId === selectedSkuId) ?? null,
    [data, selectedSkuId],
  );
  /**
   * 服务费口径必须与后端 SHOPPING_SERVICE_FEE_RATE 一致：商品价 × 10%。
   * 目录商品（京东精选池同步，无商家报价）没有 quote，此时用目录价现算，
   * 避免服务费显示成 0 而与实际下单金额不符。
   */
  const unitGoodsFen = selectedSku
    ? selectedSku.priceFen
    : data?.quote?.goodsFen ?? data?.catalog?.priceFen ?? 0;
  // 数量：默认 1，1–99；影响商品价/服务费/总价（运费按单次计）。
  const [quantity, setQuantity] = useState(1);
  const displayGoodsFen = unitGoodsFen * quantity;
  const displayFreightFen = data?.quote?.freightFen ?? 0;
  const displayServiceFeeFen = data?.quote
    ? Math.round((data.quote.serviceFeeFen || 0) * quantity)
    : Math.round(displayGoodsFen * SHOPPING_SERVICE_FEE_RATE);
  const totalFen = displayGoodsFen + displayFreightFen + displayServiceFeeFen;
  const quoteExpired = data?.quote ? new Date(data.quote.expiresAt).getTime() < Date.now() : false;
  /** 目录商品（京东等官方目录同步）：无商家报价，走官方平台购买。 */

  /** 帮我下单：建需求 → 取报价 → 列出供应商让用户自己选（不是系统派单）。 */
  const orderNow = async (): Promise<void> => {
    if (!data || ordering) return;
    setOrdering(true);
    setOrderError(null);
    try {
      await ensureAnonymousSession(locale);
      const created = await apiFetch<{ requestId: string }>('/shopping/requests', {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body: { locale, originalText: data.originalTitle },
      });
      const searched = await apiFetch<{ quotes: Array<{ quoteId: string; productId: string | null }> }>(
        '/shopping/requests/' + created.requestId + '/search',
        { method: 'POST', body: { refresh: false } },
      );
      const match = searched.quotes.find((quote) => quote.productId === data.productId) ?? searched.quotes[0];
      if (!match) throw new Error('no_quote');
      // 交付模块已选提货点（代收服务商）时直接下单；没选才弹选择层兜底。
      if (pickupId) {
        const selected = await apiFetch<{ shoppingOrder: { orderId: string } }>(
          '/shopping/requests/' + created.requestId + '/select',
          {
            method: 'POST',
            headers: { 'Idempotency-Key': newIdempotencyKey() },
            body: { quoteId: match.quoteId, preferredFulfillerMerchantId: pickupId, quantity },
          },
        );
        navigate('/orders/' + selected.shoppingOrder.orderId + '?type=shopping');
        return;
      }
      const fulfillment = await apiFetch<{ items: SupplierOption[] }>('/shopping/fulfillers?locale=' + locale);
      if ((fulfillment.items ?? []).length === 0) throw new Error('no_supplier');
      setPicker({ requestId: created.requestId, quoteId: match.quoteId, suppliers: fulfillment.items });
    } catch {
      setOrderError(t('chat.errorGeneric'));
    } finally {
      setOrdering(false);
    }
  };

  /** 选定供应商：订单直接归属该供应商（pending_payment），再跳付款页。 */
  const pickSupplier = async (merchantId: string): Promise<void> => {
    if (!picker || picking) return;
    setPicking(true);
    setOrderError(null);
    try {
      const selected = await apiFetch<{ shoppingOrder: { orderId: string } }>(
        '/shopping/requests/' + picker.requestId + '/select',
        {
          method: 'POST',
          headers: { 'Idempotency-Key': newIdempotencyKey() },
          body: { quoteId: picker.quoteId, preferredFulfillerMerchantId: merchantId, quantity },
        },
      );
      setPicker(null);
      navigate('/orders/' + selected.shoppingOrder.orderId + '?type=shopping');
    } catch {
      setOrderError(t('chat.errorGeneric'));
    } finally {
      setPicking(false);
    }
  };

  const advicePrefs = useMemo(() => loadAdviceContext(), []);
  const budget = data ? budgetFit(data.quote?.totalFen ?? data.catalog?.priceFen ?? 0, advicePrefs.budgetFen) : 'unknown';

  return (
    <AppShell
      active="shop"
      testId="product-detail"
      footer={
        <div className="col" style={{ gap: 6 }}>
          {orderError ? (
            <span className="ktt-notice" data-testid="product-order-error">
              {orderError}
            </span>
          ) : null}
          <div style={{ display: 'flex', gap: 8, width: '100%' }}>
            <div style={{ flex: 1 }}>
              <Button
                size="sm"
                block
                testId="product-buy-proxy"
                disabled={ordering}
                onClick={() => void orderNow()}
              >
                {ordering ? t('common.loading') : t('detail.product.action.buy_proxy')}
              </Button>
            </div>
            <div style={{ flex: 1 }}>
              <Button
                size="sm"
                block
                testId="product-view-detail"
                onClick={() => {
                  // 兜底：历史数据可能缺协议（jingfen.jd.com/...），直接 open 会被当成站内路径。
                  const raw = data?.sourceUrl ?? data?.catalog?.purchaseUrl ?? null;
                  const url = raw
                    ? /^https?:\/\//i.test(raw)
                      ? raw
                      : 'https://' + raw.replace(/^\/+/, '')
                    : null;
                  if (url) {
                    window.open(url, '_blank', 'noopener,noreferrer');
                    return;
                  }
                  document.querySelector('[data-testid="product-gallery"]')?.scrollIntoView({ behavior: 'smooth' });
                }}
              >
                {t('detail.product.action.view_detail')}
              </Button>
            </div>
          </div>
        </div>
      }
    >
      <div className="page-head">
        <div className="row-gap10 align-center">
          <button type="button" className="round-btn round-btn--back" aria-label={t('common.back')} onClick={() => navigate(-1)}>
            <Icon name="back" size={17} />
          </button>
          <h1 className="page-title">{t('detail.product.title')}</h1>
        </div>
      </div>

      {loading ? <p className="ktt-notice">{t('order.loading')}</p> : null}
      {!data && error ? <p className="ktt-notice">{t(error)}</p> : null}

      {data ? (
        <div className="pd-page">
          {/* 01 主图 */}
          <DetailSection no="01" title={t('detail.product.section.gallery')} testId="product-gallery">
            <div className="pd-hero pd-hero--compact">
              {heroImages.length > 0 ? (
                <img
                  src={heroImages[heroIndex % heroImages.length]?.url}
                  alt={heroImages[heroIndex % heroImages.length]?.caption ?? data.originalTitle}
                />
              ) : (
                <div className="pd-hero--empty" data-testid="product-gallery-empty">
                  {t('detail.product.gallery.unavailable')}
                </div>
              )}
            </div>
            {heroImages.length > 1 ? (
              <div className="pd-dots" data-testid="product-gallery-dots">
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

          {/* 02 商品信息 */}
          <DetailSection no="02" title={t('detail.product.section.info')}>
            <span className="pd-title-main" data-testid="product-title">
              {locale !== 'zh-CN' && data.translatedTitle ? data.translatedTitle : data.originalTitle}
            </span>
            {data.translatedTitle ? (
              <span className="pd-price-sub">
                {locale !== 'zh-CN' ? data.originalTitle : data.translatedTitle}
              </span>
            ) : null}
            {data.translationStatus === 'machine_draft' ? (
              <span className="pd-badge">{t('detail.product.identity.machine_translation')}</span>
            ) : null}
            {data.brand || (data.categoryPath && data.categoryPath.length > 0) ? (
              <div className="chips-wrap" data-testid="product-brand-category">
                {data.brand ? <span className="qchip">{data.brand}</span> : null}
                {(data.categoryPath ?? []).map((name) => (
                  <span key={name} className="qchip">
                    {name}
                  </span>
                ))}
              </div>
            ) : null}
            {data.shop && data.shop.name ? (
              <div className="pd-row" data-testid="product-shop" style={{ marginTop: 6 }}>
                <span>{t('detail.product.shop.label')}</span>
                <span className="strong-11">
                  {data.shop.name}
                  {data.shop.level != null ? ' · ' + String(data.shop.level) : ''}
                </span>
              </div>
            ) : null}
          </DetailSection>

          {/* 03 价格 */}
          <DetailSection no="03" title={t('detail.product.section.price')} testId="product-quote">
            <span className="pd-price">{yuan(totalFen)}</span>
            <div className="col" style={{ gap: 6 }}>
              <div className="pd-row" data-testid="product-quantity">
                <span>{t('detail.product.quote.quantity')}</span>
                <span className="row-gap10 align-center">
                  <button
                    type="button"
                    className="qchip"
                    aria-label="minus"
                    disabled={quantity <= 1}
                    onClick={() => setQuantity((current) => Math.max(1, current - 1))}
                    data-testid="product-qty-minus"
                  >
                    −
                  </button>
                  <span className="strong-11" data-testid="product-qty-value">
                    {String(quantity)}
                  </span>
                  <button
                    type="button"
                    className="qchip"
                    aria-label="plus"
                    disabled={quantity >= 99}
                    onClick={() => setQuantity((current) => Math.min(99, current + 1))}
                    data-testid="product-qty-plus"
                  >
                    +
                  </button>
                </span>
              </div>
              <div className="pd-row">
                <span>{t('detail.product.quote.goods')}</span>
                <span data-testid="product-goods-total">{yuan(displayGoodsFen)}</span>
              </div>
              <div className="pd-row">
                <span>{t('detail.product.quote.freight')}</span>
                <span>{yuan(displayFreightFen)}</span>
              </div>
              <div className="pd-row">
                <span>{t('detail.product.quote.service_fee')}</span>
                <span data-testid="product-service-fee">{yuan(displayServiceFeeFen)}</span>
              </div>
              <div className="pd-row" style={{ borderTop: '1px solid var(--line-brand)', paddingTop: 6 }}>
                <span>{t('detail.product.quote.total')}</span>
                <span className="price" data-testid="product-total">{yuan(totalFen)}</span>
              </div>
            </div>
            {data.quote === null ? null : (
              <span className="pd-price-sub">
                {quoteExpired
                  ? t('detail.product.quote.expired')
                  : t('detail.product.quote.valid_until') + new Date(data.quote.expiresAt).toLocaleTimeString()}
              </span>
            )}
          </DetailSection>

          {/* 04 小二哥建议 */}
          <DetailSection no="04" title={t('detail.product.section.advice')} testId="product-recommendation">
            {data.recommendation.reasonText ? (
              <div className="advice-card" style={{ border: 0, background: 'transparent', padding: 0 }}>
                <p className="advice-text">
                  {data.recommendation.reasonText}
                  {data.recommendation.degraded ? ' · ' + t('detail.product.recommendation.degraded') : ''}
                </p>
                {budget !== 'unknown' && advicePrefs.budgetFen !== null ? (
                  <p className="advice-text" data-testid="product-budget-fit">
                    {budget === 'within'
                      ? t('detail.advice.budget.within', { budget: (advicePrefs.budgetFen / 100).toFixed(0) })
                      : t('detail.advice.budget.over', {
                          over: (((data.quote?.totalFen ?? data.catalog?.priceFen ?? 0) - advicePrefs.budgetFen) / 100).toFixed(0),
                        })}
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="pd-empty">{t('detail.product.recommendation.empty')}</div>
            )}
          </DetailSection>

          {/* 05 交付 */}
          <DetailSection no="05" title={t('detail.product.delivery.title')} testId="product-delivery">
            <div className="pd-row">
              <span>{t('detail.product.delivery.days')}</span>
              <span>
                {data.delivery.daysMin !== null && data.delivery.daysMax !== null
                  ? String(data.delivery.daysMin) + '–' + String(data.delivery.daysMax) + t('detail.product.unit.days')
                  : t('detail.product.state.unknown')}
              </span>
            </div>
            <div className="col" style={{ gap: 6 }}>
              <span className="pd-price-sub">{t('detail.product.delivery.pickup_hint')}</span>
              {suppliers.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }} data-testid="product-pickup-options">
                  {suppliers.slice(0, 5).map((supplier) => (
                    <button
                      key={supplier.merchantId}
                      type="button"
                      className={pickupId === supplier.merchantId ? 'qchip qchip--active' : 'qchip'}
                      data-testid={'product-pickup-' + supplier.merchantId}
                      onClick={() => setPickupId(supplier.merchantId)}
                    >
                      {supplier.displayName}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="pd-empty">{t('detail.product.delivery.empty')}</div>
              )}
              {selectedSupplier ? (
                <span className="pd-price-sub" data-testid="product-pickup-selected">
                  {selectedSupplier.displayName}
                  {selectedSupplier.addressText ? ' · ' + selectedSupplier.addressText : ''}
                </span>
              ) : null}
            </div>
            <div className="pd-row" style={{ alignItems: 'center' }}>
              <span>{t('detail.product.delivery.code')}</span>
              <span className="pd-price-sub" data-testid="product-pickup-code">
                {t('detail.product.delivery.code_hint')}
              </span>
            </div>
            {data.delivery.note ? <span className="pd-price-sub">{data.delivery.note}</span> : null}
          </DetailSection>

          {/* 06 规格（原 06 选择规格 + 07 规格参数 合并） */}
          <DetailSection no="06" title={t('detail.product.attributes.title')} testId="product-skus">
            {data.skus.length > 0 ? (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }} data-testid="product-sku-options">
                  {data.skus.map((sku) => (
                    <button
                      key={sku.skuId}
                      type="button"
                      className={selectedSkuId === sku.skuId ? 'qchip qchip--active' : 'qchip'}
                      disabled={sku.stockState === 'unavailable'}
                      onClick={() => setSelectedSkuId(sku.skuId)}
                      data-testid="product-sku-chip"
                    >
                      {sku.label}
                    </button>
                  ))}
                </div>
                {selectedSku?.plainHint ? <span className="pd-price-sub">{selectedSku.plainHint}</span> : null}
              </>
            ) : null}

            {data.params && data.params.length > 0
              ? data.params.slice(0, 12).map((attribute) => (
                  <div key={attribute.name + attribute.value} className="pd-row" data-testid="product-param-row">
                    <span>{attribute.name}</span>
                    <span>{attribute.value}</span>
                  </div>
                ))
              : data.attributes.length > 0
              ? data.attributes.slice(0, 6).map((attribute) => (
                  <div key={attribute.code} className="pd-row" data-testid="product-attribute-row">
                    <span>{attribute.name}</span>
                    <span>
                      {attribute.value}
                      {attribute.unit ? ' ' + attribute.unit : ''}
                    </span>
                  </div>
                ))
              : data.brand || (data.categoryPath && data.categoryPath.length > 0) ? (
                  <div data-testid="product-attributes">
                    {data.brand ? (
                      <div className="pd-row">
                        <span>{t('detail.product.brand.label')}</span>
                        <span>{data.brand}</span>
                      </div>
                    ) : null}
                    {data.categoryPath && data.categoryPath.length > 0 ? (
                      <div className="pd-row">
                        <span>{t('detail.product.category.label')}</span>
                        <span>{data.categoryPath.join(' > ')}</span>
                      </div>
                    ) : null}
                  </div>
                ) : data.skus.length === 0 ? (
                  <div className="pd-empty">{t('detail.product.attributes.empty')}</div>
                ) : null}
          </DetailSection>

          {/* 07 购买与售后（原 08） */}
          <DetailSection no="07" title={t('detail.product.disclosure.title')} testId="product-disclosures">
            {data.disclosures.length > 0 ? (
              <>
                <button type="button" className="qchip" style={{ alignSelf: 'flex-start' }} onClick={() => setDisclosureOpen((v) => !v)}>
                  {disclosureOpen ? t('common.collapse') : t('detail.product.disclosure.show')}
                </button>
                {disclosureOpen
                  ? data.disclosures.map((item) => (
                      <span key={item.code} className="pd-price-sub">
                        {item.text}
                        {item.requiredAck ? ' · ' + t('detail.product.disclosure.must_ack') : ''}
                      </span>
                    ))
                  : null}
              </>
            ) : (
              <div className="pd-empty">{t('detail.product.disclosure.empty')}</div>
            )}
          </DetailSection>

          {/* 09 评价 */}
          <DetailSection no="08" title={t('detail.product.reviews.title')} testId="product-reviews">
            {data.sales30d != null && data.sales30d > 0 ? (
              <div className="pd-row" data-testid="product-sales30d">
                <span>{t('detail.product.reviews.sales30d')}</span>
                <span>{String(data.sales30d)}</span>
              </div>
            ) : null}
            {data.reviewsSummary.sampleCount > 0 || data.reviewsSummary.goodRate != null ? (
              <div className="pd-row" data-testid="product-reviews-summary">
                {data.reviewsSummary.average != null ? (
                  <span>★ {String(data.reviewsSummary.average)}</span>
                ) : null}
                {data.reviewsSummary.goodRate != null ? (
                  <span>
                    {t('detail.product.reviews.good_rate')} {String(data.reviewsSummary.goodRate)}%
                  </span>
                ) : null}
                <span>
                  {String(data.reviewsSummary.sampleCount)} {t('detail.product.reviews.count')}
                </span>
              </div>
            ) : (
              <div className="pd-empty">{t('detail.product.reviews.empty')}</div>
            )}
          </DetailSection>

          {data.detailImages && data.detailImages.length > 0 ? (
            <DetailSection no="09" title={t('detail.product.detail_images.title')} testId="product-detail-images">
              <div className="col" style={{ gap: 6 }}>
                {data.detailImages.map((url, index) => (
                  <img
                    key={url + String(index)}
                    src={url}
                    alt={t('detail.product.detail_images.title')}
                    loading="lazy"
                    style={{ width: '100%', display: 'block', borderRadius: 8 }}
                  />
                ))}
              </div>
            </DetailSection>
          ) : null}
        </div>
      ) : null}

      <BottomSheet
        open={picker !== null}
        title={t('detail.product.order.pick_supplier')}
        onClose={() => setPicker(null)}
        testId="product-supplier-picker"
      >
        <div className="col" style={{ gap: 8 }}>
          {(picker?.suppliers ?? []).map((supplier) => (
            <button
              key={supplier.merchantId}
              type="button"
              className="qchip"
              data-testid={'product-supplier-' + supplier.merchantId}
              disabled={picking}
              style={{ width: '100%', textAlign: 'left', display: 'block' }}
              onClick={() => void pickSupplier(supplier.merchantId)}
            >
              <span className="strong-11">{supplier.displayName}</span>
              {supplier.addressText ? <span className="meta-9"> · {supplier.addressText}</span> : null}
            </button>
          ))}
        </div>
      </BottomSheet>
    </AppShell>
  );
}
