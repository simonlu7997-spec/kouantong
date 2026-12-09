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
  /** 目录商品降级信息：官方价 + 官方购买链接。 */
  catalog?: {
    mode: 'external';
    platform: string;
    priceFen: number;
    purchaseUrl: string;
  } | null;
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
  reviewsSummary: { average: number | null; sampleCount: number; sourceLabel: string };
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
  const heroImages = useMemo(() => (data?.media ?? []).slice(0, 3), [data?.media]);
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
        const res = await apiFetch<{ items: SupplierOption[] }>('/shopping/fulfillers');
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

  /** 4 位提货码：商品 ID + 本机盐做稳定哈希，刷新不变；仅展示用途，最终以订单页为准。 */
  const pickupCode = useMemo(() => {
    if (!productId) return '0000';
    let salt = 'local';
    try {
      salt = window.localStorage.getItem('ktt.pickup.salt') ?? '';
      if (!salt) {
        salt = Math.random().toString(36).slice(2, 10);
        window.localStorage.setItem('ktt.pickup.salt', salt);
      }
    } catch {
      salt = 'local';
    }
    let hash = 0;
    const source = productId + ':' + salt;
    for (let i = 0; i < source.length; i += 1) {
      hash = (hash * 31 + source.charCodeAt(i)) % 100000;
    }
    return String(1000 + (hash % 9000));
  }, [productId]);

  const selectedSupplier = useMemo(
    () => suppliers.find((supplier) => supplier.merchantId === pickupId) ?? null,
    [suppliers, pickupId],
  );

  const selectedSku = useMemo(
    () => data?.skus.find((sku) => sku.skuId === selectedSkuId) ?? null,
    [data, selectedSkuId],
  );
  const totalFen = selectedSku && data
    ? selectedSku.priceFen + (data.quote?.freightFen ?? 0) + (data.quote?.serviceFeeFen ?? 0)
    : data?.quote?.totalFen ?? data?.catalog?.priceFen ?? 0;
  const quoteExpired = data?.quote ? new Date(data.quote.expiresAt).getTime() < Date.now() : false;
  /** 目录商品（京东等官方目录同步）：无商家报价，走官方平台购买。 */
  const catalogMode = Boolean(data && data.quote === null && data.catalog?.purchaseUrl);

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
            body: { quoteId: match.quoteId, preferredFulfillerMerchantId: pickupId },
          },
        );
        navigate('/orders/' + selected.shoppingOrder.orderId + '?type=shopping');
        return;
      }
      const fulfillment = await apiFetch<{ items: SupplierOption[] }>('/shopping/fulfillers');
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
          body: { quoteId: picker.quoteId, preferredFulfillerMerchantId: merchantId },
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
          {catalogMode ? (
            <Button
              size="sm"
              testId="product-open-external"
              onClick={() => {
                const url = data?.catalog?.purchaseUrl;
                if (url) window.open(url, '_blank', 'noopener,noreferrer');
              }}
            >
              去{data?.catalog?.platform === 'jd' ? '京东' : ''}购买
            </Button>
          ) : (
            <Button
              size="sm"
              testId="product-submit-lead"
              disabled={quoteExpired || ordering}
              onClick={() => void orderNow()}
            >
              {ordering ? t('common.loading') : t('detail.product.action.order_now')}
            </Button>
          )}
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
              {data.originalTitle}
            </span>
            {data.translatedTitle ? <span className="pd-price-sub">{data.translatedTitle}</span> : null}
            {data.translationStatus === 'machine_draft' ? (
              <span className="pd-badge">{t('detail.product.identity.machine_translation')}</span>
            ) : null}
          </DetailSection>

          {/* 03 价格 */}
          <DetailSection no="03" title={t('detail.product.section.price')} testId="product-quote">
            <span className="pd-price">{yuan(totalFen)}</span>
            <div className="col" style={{ gap: 6 }}>
              <div className="pd-row">
                <span>{t('detail.product.quote.goods')}</span>
                <span>{yuan(selectedSku ? selectedSku.priceFen : (data.quote?.goodsFen ?? data.catalog?.priceFen ?? 0))}</span>
              </div>
              <div className="pd-row">
                <span>{t('detail.product.quote.freight')}</span>
                <span>{yuan(data.quote?.freightFen ?? 0)}</span>
              </div>
              <div className="pd-row">
                <span>{t('detail.product.quote.service_fee')}</span>
                <span>{yuan(data.quote?.serviceFeeFen ?? 0)}</span>
              </div>
            </div>
            <span className="pd-price-sub">
              {data.quote === null
                ? '官方目录商品 · 点击下方按钮前往官方平台购买'
                : quoteExpired
                  ? t('detail.product.quote.expired')
                  : t('detail.product.quote.valid_until') + new Date(data.quote.expiresAt).toLocaleTimeString()}
            </span>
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
              <span className="pd-code" data-testid="product-pickup-code">
                {pickupCode}
              </span>
            </div>
            {data.delivery.note ? <span className="pd-price-sub">{data.delivery.note}</span> : null}
          </DetailSection>

          {/* 06 规格 */}
          <DetailSection no="06" title={t('detail.product.sku.title')} testId="product-skus">
            {data.skus.length > 0 ? (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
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
            ) : (
              <div className="pd-empty">{t('detail.product.sku.empty')}</div>
            )}
          </DetailSection>

          {/* 07 规格参数 */}
          <DetailSection no="07" title={t('detail.product.attributes.title')} testId="product-attributes">
            {data.attributes.length > 0 ? (
              data.attributes.slice(0, 6).map((attribute) => (
                <div key={attribute.code} className="pd-row">
                  <span>{attribute.name}</span>
                  <span>
                    {attribute.value}
                    {attribute.unit ? ' ' + attribute.unit : ''}
                  </span>
                </div>
              ))
            ) : (
              <div className="pd-empty">{t('detail.product.attributes.empty')}</div>
            )}
          </DetailSection>

          {/* 08 购买与售后 */}
          <DetailSection no="08" title={t('detail.product.disclosure.title')} testId="product-disclosures">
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
          <DetailSection no="09" title={t('detail.product.reviews.title')} testId="product-reviews">
            {data.reviewsSummary.sampleCount > 0 ? (
              <div className="pd-row">
                <span>★ {String(data.reviewsSummary.average ?? '')}</span>
                <span>
                  {String(data.reviewsSummary.sampleCount)} {t('detail.product.reviews.count')}
                </span>
              </div>
            ) : (
              <div className="pd-empty">{t('detail.product.reviews.empty')}</div>
            )}
          </DetailSection>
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
