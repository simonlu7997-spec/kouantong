/**
 * @ktt/h5 / pages / ShopPage —— 购物代搜（ARCH_SPEC_redesign_v2 §3.4）
 * 描述 → POST /shopping/requests → /search（候选 ≤3）→ /select → 订单状态。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, LocaleSwitcher } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { SUPPORTED_LOCALES } from '../index.ts';
import {
  ApiError,
  apiFetch,
  ensureAnonymousSession,
  newIdempotencyKey,
  type ShoppingRequestListItem,
} from '../lib/api.ts';
import { H5_ANALYTICS_EVENT, track } from '../lib/analytics.ts';
import { Icon } from '../components/Icon.tsx';
import { AppShell } from '../components/AppShell.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { SkeletonList } from '../components/Skeleton.tsx';
import { OrderStatusCard } from '../components/OrderStatusCard.tsx';
import { PromotionCard, type PromotionCardData } from '../components/PromotionCard.tsx';

interface Quote {
  quoteId: string;
  /** 对应商品详情页 /products/:id；向量检索可能没命中具体商品，允许为 null。 */
  productId?: string | null;
  title: string;
  totalFen: number;
  itemPriceFen: number;
  estimatedShippingFen: number;
  serviceFeeFen: number;
  rank: number;
  sourceLabel?: string;
  deliveryLabel?: string;
  refundLabel?: string;
  imageUrl?: string | null;
}

interface FulfillerOption {
  merchantId: string;
  displayName: string;
  addressText: string;
}

export function ShopPage() {
  const { locale, t, change } = useLocale();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const orderId = searchParams.get('orderId');
  // 来自对话交接的关联 id（?h=），用于计算错误 handoff 率。
  const handoffId = searchParams.get('h');
  const [text, setText] = useState('');

  // 从小二哥过来时带 ?query=<描述>：只预填，不自动提交 —— 用户在这里确认规格后再点搜索。
  useEffect(() => {
    const incoming = searchParams.get('query');
    if (incoming) setText(incoming);
  }, [searchParams]);
  const [quotes, setQuotes] = useState<Quote[] | null>(null);

  // 从交接进来却没有任何候选 = 一次错误的交接（preview_empty 计入错误分子）。
  useEffect(() => {
    if (handoffId && quotes !== null && quotes.length === 0) {
      track(H5_ANALYTICS_EVENT.previewEmpty, { page: 'shop', handoffId });
    }
  }, [handoffId, quotes]);
  const [requestId, setRequestId] = useState<string | null>(null);
  /** 正在查看的历史需求（未建单）：点开后就地展示它的报价，复用同一套选择流程。 */
  const [activeRequest, setActiveRequest] = useState<{ requestId: string; requestNo: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requests, setRequests] = useState<ShoppingRequestListItem[] | null>(null);
  /**
   * 「进行中的代搜单」只展示已建单（orderId 非空）的：查询/报价阶段的单点开没有订单详情，
   * 留在列表里只会造成「能点但没反应」的误解（2026-11-19 Simon）。
   */
  const activeRequests = (requests ?? []).filter((item) => Boolean(item.orderId));
  /** 列表加载失败要和「确实没有数据」区分开：接口 500 时不能静默当空列表。 */
  const [requestsError, setRequestsError] = useState(false);
  /**
   * 幂等键按「逻辑操作」生成，而不是按 HTTP 尝试生成：
   *  - 超时/断网重试沿用同一 key 与同一请求体；
   *  - 只有确定性成功、或用户修改条件（新逻辑操作）后才轮换。
   */
  const requestKeyRef = useRef(newIdempotencyKey());
  const requestPayloadRef = useRef<{ text: string } | null>(null);
  const selectKeyRef = useRef(newIdempotencyKey());
  const selectQuoteRef = useRef<string | null>(null);
  /** 弱网不确定结果：保持同一 key，提示「结果确认中」而不是让用户重新下单。 */
  const [uncertain, setUncertain] = useState<{
    kind: 'search' | 'select';
    quoteId?: string;
    /** 弱网重试时必须复用同一个履约商家，否则会退回到「未指定」。 */
    fulfillerMerchantId?: string;
  } | null>(null);
  const [ad, setAd] = useState<PromotionCardData | null>(null);
  /** 选完报价后先指定履约商家（通常是入住酒店），再创建订单。 */
  const [pickQuoteId, setPickQuoteId] = useState<string | null>(null);
  const [fulfillers, setFulfillers] = useState<FulfillerOption[] | null>(null);
  const [pickedFulfillerId, setPickedFulfillerId] = useState<string | null>(null);

  const loadRequests = useCallback(async () => {
    try {
      // /shopping/* 需要 kt_vid 访客身份：先建会话，否则 401 KTT_1001，
      // 页面表现为「进行中代搜单」为空且搜索直接报错。
      await ensureAnonymousSession(locale);
      const page = await apiFetch<{ items: ShoppingRequestListItem[] }>('/shopping/requests');
      setRequests(page.items ?? []);
      setRequestsError(false);
    } catch {
      // 之前这里静默 setRequests([])：接口 500 时页面看起来就是「没有订单」，
      // 真实故障被伪装成空态（2026-11-16 列名歧义事故即如此）。
      setRequestsError(true);
      setRequests([]);
    }
  }, [locale]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  // 代搜页广告位（AD-05 SHOP_RESULTS_FOOTER）
  useEffect(() => {
    void (async () => {
      try {
        const page = await apiFetch<{ items: PromotionCardData[] }>(
          '/promotions?placement=SHOP_RESULTS_FOOTER&locale=' + locale,
        );
        setAd(page.items[0] ? { ...page.items[0], placement: 'SHOP_RESULTS_FOOTER' } : null);
      } catch {
        setAd(null);
      }
    })();
  }, [locale]);

  const openAd = (promotion: PromotionCardData): void => {
    if (promotion.targetType === 'external_url' && promotion.targetValue.startsWith('https://')) {
      window.location.href = promotion.targetValue;
    } else if (promotion.targetType === 'app_target') {
      navigate(promotion.targetValue);
    }
  };

  const isNetworkError = (cause: unknown): boolean => cause instanceof ApiError && cause.code === 'NETWORK';

  /**
   * 打开一条进行中的代搜单。
   *  - 已建单：直接进订单详情（原有行为）；
   *  - 未建单（仍在报价阶段）：不能再是「点了没反应」，就地加载该需求的报价供选择。
   */
  const openRequest = async (item: ShoppingRequestListItem): Promise<void> => {
    if (item.orderId) {
      navigate('/orders/' + item.orderId + '?type=shopping');
      return;
    }
    setActiveRequest({ requestId: item.requestId, requestNo: item.requestNo });
    setRequestId(item.requestId);
    setQuotes(null);
    setError(null);
    setUncertain(null);
    setLoading(true);
    try {
      await ensureAnonymousSession(locale);
      const searched = await apiFetch<{ quotes: Quote[] }>('/shopping/requests/' + item.requestId + '/search', {
        method: 'POST',
        body: { refresh: false },
      });
      setQuotes(searched.quotes);
      track(H5_ANALYTICS_EVENT.candidatesPresented, {
        category: 'shopping',
        candidateCount: searched.quotes.length,
      });
    } catch {
      setQuotes([]);
      setError(t('chat.errorGeneric'));
    } finally {
      setLoading(false);
    }
  };

  /**
   * 创建代搜需求（准备型业务写入）。
   * 幂等键按逻辑操作稳定：断网重试沿用同一 key 与冻结的请求体，
   * 只有确定性成功或用户改动描述后才轮换。
   */
  const search = async (attempt = 0): Promise<void> => {
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    if (requestPayloadRef.current === null || requestPayloadRef.current.text !== trimmed) {
      requestKeyRef.current = newIdempotencyKey();
      requestPayloadRef.current = { text: trimmed };
    }
    const payload = requestPayloadRef.current;
    const startedAt = Date.now();
    track(H5_ANALYTICS_EVENT.businessActionStarted, {
      action: 'shopping_request_create',
      attempt,
      ...(handoffId ? { handoffId } : {}),
    });
    setLoading(true);
    setError(null);
    setUncertain(null);
    try {
      await ensureAnonymousSession(locale);
      const created = await apiFetch<{ requestId: string }>('/shopping/requests', {
        method: 'POST',
        headers: { 'Idempotency-Key': requestKeyRef.current },
        body: { locale, originalText: payload.text },
      });
      requestKeyRef.current = newIdempotencyKey();
      requestPayloadRef.current = null;
      setRequestId(created.requestId);
      setActiveRequest(null);
      const searched = await apiFetch<{ quotes: Quote[] }>('/shopping/requests/' + created.requestId + '/search', {
        method: 'POST',
        body: { refresh: false },
      });
      setQuotes(searched.quotes);
      track(H5_ANALYTICS_EVENT.businessActionResolved, {
        action: 'shopping_request_create',
        latencyMs: Date.now() - startedAt,
        attempt,
      });
      track(H5_ANALYTICS_EVENT.candidatesPresented, { category: 'shopping', candidateCount: searched.quotes.length });
      await loadRequests();
    } catch (cause) {
      if (isNetworkError(cause) && attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 400 : 1200));
        return search(attempt + 1);
      }
      if (isNetworkError(cause)) {
        // 结果不确定：保留同一 key，等用户点「继续确认」，绝不诱导重新下单。
        track(H5_ANALYTICS_EVENT.businessActionUncertain, {
          action: 'shopping_request_create',
          attempt,
          ...(handoffId ? { handoffId } : {}),
        });
        setUncertain({ kind: 'search' });
        return;
      }
      requestKeyRef.current = newIdempotencyKey();
      requestPayloadRef.current = null;
      setError(t('chat.errorGeneric'));
    } finally {
      setLoading(false);
    }
  };

  /** 选定报价（交易副作用）：同一 (请求, 报价) 重试必须复用同一 key。 */
  /** 打开履约商家选择面板：只拉一次列表，后续复用。 */
  const openPicker = async (quoteId: string): Promise<void> => {
    setPickQuoteId(quoteId);
    setPickedFulfillerId(null);
    if (fulfillers !== null) return;
    try {
      await ensureAnonymousSession(locale);
      const data = await apiFetch<{ items: FulfillerOption[] }>('/shopping/fulfillers');
      setFulfillers(data.items);
    } catch {
      setFulfillers([]);
      setError(t('chat.errorGeneric'));
    }
  };

  const select = async (quoteId: string, fulfillerMerchantId: string, attempt = 0): Promise<void> => {
    if (!requestId) return;
    if (selectQuoteRef.current !== quoteId) {
      selectKeyRef.current = newIdempotencyKey();
      selectQuoteRef.current = quoteId;
    }
    const startedAt = Date.now();
    track(H5_ANALYTICS_EVENT.businessActionStarted, {
      action: 'shopping_quote_select',
      attempt,
      ...(handoffId ? { handoffId } : {}),
    });
    setLoading(true);
    setError(null);
    setUncertain(null);
    try {
      const result = await apiFetch<{ shoppingOrder: { orderId: string } }>(
        '/shopping/requests/' + requestId + '/select',
        {
          method: 'POST',
          headers: { 'Idempotency-Key': selectKeyRef.current },
          body: { quoteId, preferredFulfillerMerchantId: fulfillerMerchantId },
        },
      );
      selectKeyRef.current = newIdempotencyKey();
      selectQuoteRef.current = null;
      track(H5_ANALYTICS_EVENT.businessActionResolved, {
        action: 'shopping_quote_select',
        latencyMs: Date.now() - startedAt,
        attempt,
      });
      track(H5_ANALYTICS_EVENT.orderCreated, { category: 'shopping', orderId: result.shoppingOrder.orderId });
      navigate('/orders/' + result.shoppingOrder.orderId);
    } catch (cause) {
      if (isNetworkError(cause) && attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 400 : 1200));
        return select(quoteId, fulfillerMerchantId, attempt + 1);
      }
      if (isNetworkError(cause)) {
        track(H5_ANALYTICS_EVENT.businessActionUncertain, {
          action: 'shopping_quote_select',
          attempt,
          ...(handoffId ? { handoffId } : {}),
        });
        setUncertain({ kind: 'select', quoteId, fulfillerMerchantId });
        return;
      }
      selectKeyRef.current = newIdempotencyKey();
      selectQuoteRef.current = null;
      setError(t('chat.errorGeneric'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AppShell active="shop" testId="shop-page">
      {orderId ? <OrderStatusCard orderId={orderId} type="shopping" /> : null}

      <div className="page-head">
        <div className="col">
          <h1 className="page-title">{t('shopping.title')}</h1>
          <span className="page-sub">{t('cards.shopping.desc')}</span>
        </div>
        <LocaleSwitcher
          locales={SUPPORTED_LOCALES.map((value) => ({ value, label: t('locale.' + value) }))}
          current={locale}
          onChange={(next) => change(next as typeof locale)}
        />
      </div>

      <div className="search-hero">
        <div className="sfield">
          <Icon name="search" size={15} />
          <input
            data-testid="shopping-input"
            aria-label={t('shopping.describeLabel')}
            placeholder={t('shopping.describeLabel')}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void search();
              }
            }}
          />
          <button type="button" className="sgo" data-testid="shopping-search" aria-label={t('shopping.search')} disabled={loading} onClick={() => void search()}>
            <Icon name="arrow" size={16} />
          </button>
        </div>
        <div className="hot-tags">
          <span className="hot-label">{t('chat.shortcutsTitle')}</span>
          <button type="button" className="htag" onClick={() => setText(t('cards.shopping.title'))}>
            {t('cards.shopping.title')}
          </button>
          <button type="button" className="htag" onClick={() => setText(t('cards.orders.title'))}>
            {t('cards.orders.title')}
          </button>
        </div>
      </div>

      <div className="steps" aria-hidden="true">
        <span className="step is-active">{t('shopping.step1')}</span>
        <span className="step">{t('shopping.step2')}</span>
        <span className="step">{t('shopping.step3')}</span>
        <span className="step">{t('shopping.step4')}</span>
      </div>

      <div className="rule-note">
        <Icon name="info" size={12} />
        <span>{t('cards.shopping.desc')}</span>
      </div>

      {requestsError ? (
        <p className="ktt-notice" data-testid="shopping-requests-error">
          {t('shop.loadFailed')}
        </p>
      ) : null}

      {activeRequests.length > 0 ? (
        <section className="col" style={{ gap: 8 }}>
          <p className="section-title sm">{t('shop.activeTitle')}</p>
          <ul className="ktt-list" data-testid="shopping-requests">
            {activeRequests.map((item) => (
              <li key={item.requestId} className="proxy-card">
                {/* 已建单进订单详情；未建单（报价阶段）就地展开该需求的报价。 */}
                <button
                  type="button"
                  className="col"
                  style={{ width: '100%', background: 'none', border: 0, padding: 0, textAlign: 'left', cursor: 'pointer' }}
                  data-testid={'request-open-' + item.requestId}
                  aria-label={t('confirm.requestNoLabel') + ' ' + item.requestNo}
                  onClick={() => void openRequest(item)}
                >
                  <div className="row-between">
                    <span className="card-head" data-testid="request-no">
                      {t('confirm.requestNoLabel')}: {item.requestNo}
                    </span>
                    <span className="chip chip-green" data-testid="request-status">
                      {t('confirm.statusLabel')}: {item.status}
                    </span>
                  </div>
                  {item.budgetMaxFen !== null ? (
                    <span className="meta-9">
                      {t('confirm.budget')}: {t('confirm.budgetWithin', { amount: (item.budgetMaxFen / 100).toFixed(2) })}
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {ad ? (
        <PromotionCard promotion={ad} placement="SHOP_RESULTS_FOOTER" onOpen={openAd} testId="shop-ad" />
      ) : null}

      {uncertain ? (
        <div className="ktt-notice" data-testid="shopping-uncertain">
          <span>{t('shopping.uncertain')}</span>
          <button
            type="button"
            className="ss-go"
            data-testid="shopping-continue-confirm"
            disabled={loading}
            onClick={() => {
              if (uncertain.kind === 'select' && uncertain.quoteId && uncertain.fulfillerMerchantId) {
                void select(uncertain.quoteId, uncertain.fulfillerMerchantId);
                return;
              }
              void search();
            }}
          >
            {t('shopping.continueConfirm')}
          </button>
        </div>
      ) : null}
      {error ? <p className="ktt-notice">{error}</p> : null}

      {loading && quotes === null ? <SkeletonList count={3} /> : null}
      {quotes && quotes.length === 0 ? <EmptyState message={t('shopping.empty')} /> : null}

      {activeRequest ? (
        <p className="ktt-notice" data-testid="shop-active-request">
          {t('shop.viewingRequest')}{t('confirm.fieldSeparator')}{activeRequest.requestNo}
        </p>
      ) : null}

      {quotes && quotes.length > 0 ? (
        <p className="section-title sm">{t('shop.resultsTitle')}</p>
      ) : null}

      {quotes && quotes.length > 0 ? (
        <ul className="ktt-list" data-testid="shopping-quotes">
          {quotes.map((quote) => (
            <li
              key={quote.quoteId}
              className="product-card"
              data-testid={'quote-card-' + quote.quoteId}
              data-product-id={quote.productId ?? ''}
              role={quote.productId ? 'link' : undefined}
              tabIndex={quote.productId ? 0 : undefined}
              aria-label={quote.productId ? quote.title : undefined}
              style={{ cursor: quote.productId ? 'pointer' : 'default' }}
              onClick={() => {
                if (quote.productId) navigate('/products/' + quote.productId);
              }}
              onKeyDown={(event) => {
                if (!quote.productId) return;
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  navigate('/products/' + quote.productId);
                }
              }}
            >
              <span className="ph ph-60" aria-hidden="true">
                <span>{quote.rank}</span>
              </span>
              <div className="col flex1">
                <span className="strong-11">{quote.title}</span>
                {quote.sourceLabel ? <span className="tag-gold">{quote.sourceLabel}</span> : null}
                <div className="price-row">
                  <span className="price sm" data-testid="quote-total">
                    {t('shopping.total')} ¥{(quote.totalFen / 100).toFixed(2)}
                  </span>
                </div>
                <div className="bx-card-actions">
                  {/* 卡片整块可点进详情；「选择」保持原有下单流程，阻止冒泡以免误跳转。 */}
                  <span onClick={(event) => event.stopPropagation()}>
                    <Button size="sm" disabled={loading} onClick={() => void openPicker(quote.quoteId)}>
                      {t('choices.select')}
                    </Button>
                  </span>
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {pickQuoteId ? (
        <div className="ktt-notice" data-testid="shopping-fulfiller-picker" style={{ display: 'block' }}>
          <div className="strong-11">{t('shopping.chooseFulfiller')}</div>
          <div className="meta-9" style={{ marginBottom: 8 }}>
            {t('shopping.chooseFulfillerHint')}
          </div>
          {(fulfillers ?? []).map((item) => (
            <button
              key={item.merchantId}
              type="button"
              className="qchip"
              aria-pressed={pickedFulfillerId === item.merchantId}
              style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 6 }}
              onClick={() => setPickedFulfillerId(item.merchantId)}
            >
              {item.displayName}
              <span className="meta-9"> · {item.addressText}</span>
            </button>
          ))}
          {fulfillers && fulfillers.length === 0 ? (
            <div className="meta-9">{t('shopping.empty')}</div>
          ) : null}
          <div className="bx-card-actions" style={{ marginTop: 8 }}>
            <Button
              size="sm"
              disabled={!pickedFulfillerId || loading}
              onClick={() => {
                if (pickQuoteId && pickedFulfillerId) void select(pickQuoteId, pickedFulfillerId);
              }}
            >
              {t('common.confirm')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPickQuoteId(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}
