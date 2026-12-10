/**
 * @ktt/h5 / pages / OrderPage —— 统一订单详情（住宿 / 代搜）。
 *
 * 住宿（P0-15）：
 *   - 展示逐日价、支付方式、确认/入住/离店时间线；
 *   - pending_payment 可发起支付宝支付意图，轮询等待到账；
 *   - 未支付可直接取消；已支付取消转退款中并触发退款作业；
 *   - 到店现付不显示支付按钮，只显示到店应付与确认状态。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { apiFetch, ensureAnonymousSession, newIdempotencyKey } from '../lib/api.ts';
import { AppShell } from '../components/AppShell.tsx';
import { Icon } from '../components/Icon.tsx';

interface ShoppingOrderDetail {
  order: {
    orderId: string;
    orderNo: string;
    status: string;
    goodsAmountFen: number;
    shippingAmountFen: number;
    serviceFeeFen: number;
    totalPayableFen: number;
    fulfillerMerchantId: string | null;
    /** 提货码（8 位，服务端生成）。 */
    pickupCode?: string | null;
    /** 核销时间；null/缺省 = 未核销。 */
    pickupRedeemedAt?: string | null;
  };
  quote: { title: string; itemPriceFen: number; estimatedShippingFen: number; serviceFeeFen: number } | null;
  dispatch: { status: string; assignedMerchantId: string | null } | null;
  /** 代购服务商（按请求语言返回名称/地址）；未派单为 null。 */
  fulfiller?: { merchantId: string; displayName: string; addressText: string | null } | null;
}

interface HotelReview {
  reviewId: string;
  orderId: string;
  ratings: Record<string, number>;
  tags: string[];
  status: 'pending' | 'published' | 'hidden';
  createdAt: string | null;
}

interface HotelOrderDetail {
  orderId: string;
  orderNo: string;
  status: string;
  checkIn: string;
  checkOut: string;
  guestCount: number;
  roomCount: number;
  nightlyPriceFen: number;
  roomAmountFen: number;
  depositFen: number;
  totalPayableFen: number;
  priceSnapshot: Array<{ date: string; priceFen: number }> | null;
  paymentMode: 'online_split' | 'pay_at_hotel' | null;
  holdExpiresAt: string | null;
  merchantConfirmationExpiresAt: string | null;
  createdAt: string;
}

const HOTEL_TIMELINE = [
  'pending_payment',
  'paid',
  'merchant_confirmed',
  'checked_in',
  'completed',
] as const;

const STATUS_KEY: Record<string, string> = {
  pending_inventory: 'order.statusPendingInventory',
  pending_payment: 'order.statusPendingPayment',
  pending_merchant_confirmation: 'order.statusPendingConfirm',
  paid: 'order.statusPaid',
  merchant_confirmed: 'order.statusConfirmed',
  checked_in: 'order.statusCheckedIn',
  completed: 'order.statusCompleted',
  cancelled: 'order.statusCancelled',
  refund_pending: 'order.statusRefundPending',
  refunded: 'order.statusRefunded',
  expired: 'order.statusExpired',
};

function yuan(fen: number): string {
  return '¥' + (fen / 100).toFixed(2);
}

export function OrderPage() {
  const { orderId } = useParams();
  const [searchParams] = useSearchParams();
  const orderType = searchParams.get('type') === 'hotel' ? 'hotel' : 'shopping';
  const { locale, t } = useLocale();
  const navigate = useNavigate();

  const [shopping, setShopping] = useState<ShoppingOrderDetail | null>(null);
  const [hotel, setHotel] = useState<HotelOrderDetail | null>(null);
  const [review, setReview] = useState<HotelReview | null>(null);
  const [rating, setRating] = useState(5);
  const [reviewTags, setReviewTags] = useState<string[]>([]);
  const [reviewText, setReviewText] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // 取消原因不再让用户选，固定按 plan_changed 上报（接口仍要求 reasonCode）。
  const [cancelReason] = useState<string>('plan_changed');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const [payNote, setPayNote] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const pollCount = useRef(0);

  const load = useCallback(async (silent = false): Promise<void> => {
    if (!orderId) return;
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      await ensureAnonymousSession(locale);
      if (orderType === 'hotel') {
        const detail = await apiFetch<{ order: HotelOrderDetail; review: HotelReview | null }>(
          '/hotel-orders/' + orderId,
        );
        setHotel(detail.order);
        setReview(detail.review);
      } else {
        const detail = await apiFetch<ShoppingOrderDetail>(
          '/shopping-orders/' + orderId + '?locale=' + locale,
        );
        setShopping(detail);
      }
    } catch {
      if (!silent) setLoadError('order.notFound');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [orderId, locale, orderType]);

  useEffect(() => {
    void load();
  }, [load]);

  // 支付/退款是异步到账：未终态时轮询，最多 10 次（约 1 分钟），不无限打接口。
  useEffect(() => {
    if (orderType !== 'hotel' || !hotel) return;
    const pending = ['pending_payment', 'paid', 'refund_pending', 'pending_merchant_confirmation'].includes(hotel.status);
    if (!pending || pollCount.current >= 10) return;
    const timer = window.setTimeout(() => {
      pollCount.current += 1;
      void load(true);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [hotel, orderType, load]);

  const pay = async (): Promise<void> => {
    if (!orderId) return;
    setPaying(true);
    setPayError(null);
    setPayNote(null);
    try {
      const path = orderType === 'hotel'
        ? '/hotel-orders/' + orderId + '/payment-intents'
        : '/shopping-orders/' + orderId + '/payment-intents';
      const intent = await apiFetch<{
        paymentNo: string;
        alipayTradeParams: Record<string, string>;
        expiresAt: string;
      }>(path, {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body: { returnPath: '/orders/' + orderId + '?type=' + orderType },
      });
      const target = intent.alipayTradeParams?.gatewayUrl ?? intent.alipayTradeParams?.orderStr ?? '';
      if (target.startsWith('http')) {
        window.location.href = target;
        return;
      }
      setPayNote(t('order.paymentCreated') + ' ' + intent.paymentNo);
    } catch (cause) {
      const err = cause as { code?: string; details?: { reason?: string } } | null;
      if (err?.code === 'KTT_2003') {
        setPayError(err.details?.reason === 'merchant_not_online' ? 'order.merchantNotOnline' : 'order.waitDispatch');
      } else if (err?.code === 'KTT_1000') {
        setPayError('order.merchantNotOnline');
      } else {
        setPayError('chat.errorGeneric');
      }
    } finally {
      setPaying(false);
    }
  };

  const cancel = async (): Promise<void> => {
    if (!orderId) return;
    setCancelling(true);
    setActionError(null);
    try {
      if (orderType === 'shopping') {
        const result = await apiFetch<{ order: ShoppingOrderDetail['order'] }>(
          '/shopping-orders/' + orderId + '/cancel',
          {
            method: 'POST',
            headers: { 'Idempotency-Key': newIdempotencyKey() },
            body: { reasonCode: cancelReason },
          },
        );
        setShopping((current) => (current ? { ...current, order: result.order } : current));
        return;
      }
      const result = await apiFetch<{ order: HotelOrderDetail; refundStatus: string }>(
        '/hotel-orders/' + orderId + '/cancel',
        {
          method: 'POST',
          headers: { 'Idempotency-Key': newIdempotencyKey() },
          body: { reasonCode: cancelReason },
        },
      );
      setHotel(result.order);
    } catch {
      setActionError('order.cancelFailed');
    } finally {
      setCancelling(false);
    }
  };

  const submitReview = async (): Promise<void> => {
    if (!orderId) return;
    setReviewSubmitting(true);
    setReviewError(null);
    try {
      const result = await apiFetch<{ review: HotelReview }>('/hotel-orders/' + orderId + '/reviews', {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body: {
          ratings: { overall: rating },
          tags: reviewTags,
          ...(reviewText.trim() ? { text: reviewText.trim() } : {}),
        },
      });
      setReview(result.review);
    } catch {
      setReviewError('review.failed');
    } finally {
      setReviewSubmitting(false);
    }
  };

  const toggleTag = (tag: string): void => {
    setReviewTags((current) =>
      current.includes(tag) ? current.filter((item) => item !== tag) : current.length >= 8 ? current : [...current, tag],
    );
  };

  const hasData = orderType === 'hotel' ? hotel !== null : shopping !== null;
  const summary = orderType === 'hotel'
    ? hotel
      ? { orderNo: hotel.orderNo, status: hotel.status, totalFen: hotel.totalPayableFen }
      : null
    : shopping
      ? { orderNo: shopping.order.orderNo, status: shopping.order.status, totalFen: shopping.order.totalPayableFen }
      : null;

  const canPayHotel =
    orderType === 'hotel' &&
    hotel?.status === 'pending_payment' &&
    hotel.paymentMode !== 'pay_at_hotel';
  /** 代购订单：未付款可取消（已支付需走退款流程）。 */
  const canCancelShopping = orderType === 'shopping' && shopping?.order.status === 'pending_payment';
  const canCancelHotel =
    orderType === 'hotel' &&
    hotel !== null &&
    ['pending_payment', 'pending_merchant_confirmation', 'paid', 'merchant_confirmed'].includes(hotel.status);

  const timelineIndex = useMemo(() => {
    if (!hotel) return -1;
    if (hotel.status === 'pending_merchant_confirmation') return 0;
    return HOTEL_TIMELINE.indexOf(hotel.status as (typeof HOTEL_TIMELINE)[number]);
  }, [hotel]);

  const canPay =
    orderType === 'shopping' &&
    shopping?.order.status === 'pending_payment' &&
    Boolean(shopping?.order.fulfillerMerchantId);

  return (
    <AppShell active="shop" testId="order-page">
      <div className="page-head">
        <div className="row-gap10 align-center">
          <button
            type="button"
            className="round-btn round-btn--back"
            aria-label={t('common.back')}
            onClick={() => navigate(orderType === 'hotel' ? '/stay' : '/shop')}
          >
            <Icon name="back" size={17} />
          </button>
          <h1 className="page-title">{t('order.title')}</h1>
        </div>
      </div>

      {loading ? <p className="ktt-notice">{t('order.loading')}</p> : null}
      {!hasData && loadError ? <p className="ktt-notice">{t(loadError)}</p> : null}

      {summary ? (
        <div className="col" style={{ gap: 12 }}>
          <div className="ktt-notice" style={{ display: 'block' }} data-testid="order-summary">
            <div className="row-between">
              <span>{t('order.orderNo')}</span>
              <span className="strong-11">{summary.orderNo}</span>
            </div>
            {orderType === 'shopping' && shopping?.order.pickupCode ? (
              <div className="row-between" data-testid="order-pickup-code">
                <span>{t('order.pickupCode')}</span>
                <span className="strong-13">{shopping.order.pickupCode}</span>
              </div>
            ) : null}
            <div className="row-between">
              <span>{t('order.status')}</span>
              <span className="strong-11">{t(STATUS_KEY[summary.status] ?? 'order.status')}</span>
            </div>
            <div className="row-between">
              <span>{t('order.amount')}</span>
              <span className="price">{yuan(summary.totalFen)}</span>
            </div>
          </div>

          {orderType === 'hotel' && hotel ? (
            <>
              <div className="ktt-notice" style={{ display: 'block' }} data-testid="order-hotel-timeline">
                <div className="strong-11">{t('order.timeline')}</div>
                <div className="col" style={{ gap: 4, marginTop: 6 }}>
                  {(hotel.paymentMode === 'pay_at_hotel'
                    ? (['pending_merchant_confirmation', 'merchant_confirmed', 'checked_in', 'completed'] as const)
                    : HOTEL_TIMELINE
                  ).map((step, index) => {
                    const reached = timelineIndex >= index;
                    return (
                      <span key={step} className="meta-9" style={{ opacity: reached ? 1 : 0.45 }}>
                        {reached ? '● ' : '○ '}
                        {t(STATUS_KEY[step] ?? 'order.status')}
                      </span>
                    );
                  })}
                </div>
              </div>

              <div className="ktt-notice" style={{ display: 'block' }} data-testid="order-hotel">
                <div className="strong-11">{t('order.stayOverview')}</div>
                <div className="row-between">
                  <span>{t('order.checkIn')}</span>
                  <span>{hotel.checkIn}</span>
                </div>
                <div className="row-between">
                  <span>{t('order.checkOut')}</span>
                  <span>{hotel.checkOut}</span>
                </div>
                <div className="row-between">
                  <span>{t('order.roomsGuests')}</span>
                  <span>{hotel.roomCount} × {hotel.guestCount}</span>
                </div>
                <div className="row-between">
                  <span>{t('order.roomAmount')}</span>
                  <span>{yuan(hotel.roomAmountFen)}</span>
                </div>
                <div className="row-between">
                  <span>{t('order.deposit')}</span>
                  <span>{yuan(hotel.depositFen)}</span>
                </div>
                <div className="row-between">
                  <span>{t('order.paymentMethod')}</span>
                  <span>
                    {hotel.paymentMode === 'pay_at_hotel' ? t('hotel.payAtHotel') : t('hotel.payOnline')}
                  </span>
                </div>
              </div>

              {hotel.priceSnapshot && hotel.priceSnapshot.length > 0 ? (
                <div className="ktt-notice" style={{ display: 'block' }} data-testid="order-nightly">
                  <div className="strong-11">{t('hotel.bookingNights')}</div>
                  {hotel.priceSnapshot.map((night) => (
                    <div key={night.date} className="row-between">
                      <span className="meta-9">{night.date}</span>
                      <span>{yuan(night.priceFen)}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}

          {orderType === 'shopping' && shopping?.quote ? (
            <div className="ktt-notice" style={{ display: 'block' }} data-testid="order-goods">
              <div className="strong-11">{t('order.goodsOverview')}</div>
              <div className="row-between">
                <span>{shopping.quote.title}</span>
              </div>
              <div className="row-between">
                <span>{t('order.goodsAmount')}</span>
                <span data-testid="order-goods-amount">{yuan(shopping.order.goodsAmountFen)}</span>
              </div>
              <div className="row-between">
                <span>{t('order.shipping')}</span>
                <span>{yuan(shopping.order.shippingAmountFen)}</span>
              </div>
              <div className="row-between">
                <span>{t('order.serviceFee')}</span>
                <span>{yuan(shopping.order.serviceFeeFen)}</span>
              </div>
              <div className="row-between" style={{ borderTop: '1px solid var(--line-brand)', paddingTop: 6 }}>
                <span>{t('order.total')}</span>
                <span className="price" data-testid="order-total">{yuan(shopping.order.totalPayableFen)}</span>
              </div>
            </div>
          ) : null}

          {orderType === 'shopping' && shopping?.fulfiller ? (
            <div className="ktt-notice" style={{ display: 'block' }} data-testid="order-fulfiller">
              <div className="strong-11">{t('order.fulfiller')}</div>
              <div className="row-between">
                <span>{t('order.fulfillerName')}</span>
                <span className="strong-11">{shopping.fulfiller.displayName}</span>
              </div>
              <div className="row-between">
                <span>{t('order.fulfillerAddress')}</span>
                <span className="meta-11">{shopping.fulfiller.addressText ?? t('order.fulfillerAddressEmpty')}</span>
              </div>
            </div>
          ) : null}

          {orderType === 'shopping' && shopping && !shopping.order.fulfillerMerchantId ? (
            <p className="ktt-notice">{t('order.waitDispatch')}</p>
          ) : null}

          {orderType === 'hotel' && hotel?.status === 'completed' ? (
            <div className="card" data-testid="order-review">
              <span className="section-title sm">{t('review.title')}</span>
              {review ? (
                <p className="meta-9" data-testid="order-review-done">
                  {review.status === 'pending' ? t('review.pending') : t('review.submitted')} · {(review.ratings.overall ?? '—')} / 5
                </p>
              ) : (
                <>
                  <div className="row-gap10 align-center" style={{ marginTop: 6 }}>
                    <span className="meta-9">{t('review.overall')}</span>
                    <select
                      className="bx-select"
                      aria-label={t('review.overall')}
                      style={{ width: 96 }}
                      value={String(rating)}
                      onChange={(event) => setRating(Number(event.target.value))}
                      data-testid="review-rating"
                    >
                      {[5, 4, 3, 2, 1].map((value) => (
                        <option key={value} value={value}>{value} / 5</option>
                      ))}
                    </select>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                    {['clean', 'quiet', 'good_location', 'friendly_staff', 'good_value', 'good_breakfast', 'spacious', 'late_checkin'].map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className="qchip"
                        aria-pressed={reviewTags.includes(tag)}
                        style={{ opacity: reviewTags.includes(tag) ? 1 : 0.6 }}
                        onClick={() => toggleTag(tag)}
                        data-testid={'review-tag-' + tag}
                      >
                        {t('review.tag.' + tag)}
                      </button>
                    ))}
                  </div>
                  <label className="ktt-field" style={{ marginTop: 8 }}>
                    <span>{t('review.textLabel')}</span>
                    <textarea
                      rows={3}
                      maxLength={500}
                      value={reviewText}
                      onChange={(event) => setReviewText(event.target.value)}
                      placeholder={t('review.textPlaceholder')}
                      data-testid="review-text"
                    />
                  </label>
                  {reviewError ? <p className="ktt-notice">{t(reviewError)}</p> : null}
                  <div style={{ marginTop: 8 }}>
                    <Button size="sm" disabled={reviewSubmitting} onClick={() => void submitReview()} testId="review-submit">
                      {reviewSubmitting ? t('review.submitting') : t('review.submit')}
                    </Button>
                  </div>
                </>
              )}
            </div>
          ) : null}

          {hotel && ['paid', 'merchant_confirmed'].includes(hotel.status) ? (
            <p className="meta-9" data-testid="order-cancel-hint">
              {t('order.cancelRefundHint')}
            </p>
          ) : null}

          <div className="bx-card-actions">
            {orderType === 'shopping' ? (
              <Button size="sm" disabled={!canPay || paying} onClick={() => void pay()}>
                {paying ? t('order.paying') : t('order.pay')}
              </Button>
            ) : null}
            {canPayHotel ? (
              <Button size="sm" disabled={paying} onClick={() => void pay()} testId="order-pay">
                {paying ? t('order.paying') : t('order.pay')}
              </Button>
            ) : null}
            {canCancelHotel || canCancelShopping ? (
              <Button size="sm" variant="ghost" disabled={cancelling} onClick={() => void cancel()} testId="order-cancel">
                {cancelling ? t('order.cancelling') : t('order.cancel')}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => void load()}>
              {t('order.refresh')}
            </Button>
          </div>

          {payError ? <p className="ktt-notice">{t(payError)}</p> : null}
          {payNote ? <p className="ktt-notice">{payNote}</p> : null}
          {actionError ? <p className="ktt-notice">{t(actionError)}</p> : null}
        </div>
      ) : null}
    </AppShell>
  );
}
