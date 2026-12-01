/**
 * @ktt/h5 / pages / HotelBookingPage —— 住宿填单与二次验价（P0-14）。
 *
 * 流程：详情页选方案 → 本页（URL 带 offer 参数）→ preview 验价 → 建单 → 订单页。
 * 约束：
 *   - 价格与政策只展示服务端快照，前端不自行计算；
 *   - 价变时不静默下单，必须让用户确认新总价；
 *   - 联系人只随请求发送，不写入 localStorage；
 *   - 提交带 Idempotency-Key，重试不会产生第二张订单。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { apiFetch, ensureAnonymousSession } from '../lib/api.ts';
import { AppShell } from '../components/AppShell.tsx';
import { Icon } from '../components/Icon.tsx';

interface HotelOffer {
  roomTypeId: string;
  roomTypeName: string;
  ratePlanId: string;
  ratePlanName: string;
  mealType: 'none' | 'breakfast';
  breakfastCount: number;
  cancellationPolicyCode: 'non_refundable' | 'free_before_18_local_day_before' | 'manual_review';
  paymentMode: 'online_split' | 'pay_at_hotel';
  nights: number;
  nightly: Array<{ date: string; basePriceFen: number; adjustmentFen: number; priceFen: number }>;
  roomAmountFen: number;
  totalFen: number;
  availableRooms: number;
  scarce: boolean;
}

interface PreviewResult {
  changed: boolean;
  previousTotalFen: number | null;
  currentTotalFen: number;
  roomAmountFen: number;
  nightly: Array<{ date: string; priceFen: number }>;
  availableRooms: number;
  paymentMode: 'online_split' | 'pay_at_hotel';
  cancellationPolicyCode: string;
  pricedAt: string;
  expiresAt: string;
}

function yuan(fen: number): string {
  return '¥' + (fen / 100).toFixed(2);
}

export function HotelBookingPage() {
  const { merchantId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { locale, t } = useLocale();

  const offerId = params.get('offerId') ?? '';
  const roomTypeId = params.get('roomTypeId') ?? '';
  const checkIn = params.get('checkIn') ?? '';
  const checkOut = params.get('checkOut') ?? '';
  const roomCount = params.get('roomCount') ?? '1';
  const guestCount = params.get('guestCount') ?? '2';

  const [offer, setOffer] = useState<HotelOffer | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [confirmedNewPrice, setConfirmedNewPrice] = useState(false);

  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [arrivalTime, setArrivalTime] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const loadOffer = useCallback(async (): Promise<void> => {
    if (!merchantId || !roomTypeId || !checkIn || !checkOut) {
      setError('hotel.bookingInvalidLink');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await ensureAnonymousSession(locale);
      const query = new URLSearchParams({ checkIn, checkOut, roomCount, guestCount, roomTypeId, locale });
      const result = await apiFetch<{ items: HotelOffer[] }>('/hotels/' + merchantId + '/offers?' + query.toString());
      const matched = result.items.find((item) => item.ratePlanId === offerId) ?? result.items[0] ?? null;
      if (!matched) {
        setError('hotel.offersEmpty');
      } else {
        setOffer(matched);
        // 首次预览：价变只提示，不阻断。
        const previewData = await apiFetch<PreviewResult>('/hotel-orders/preview', {
          method: 'POST',
          body: {
            merchantId,
            roomTypeId: matched.roomTypeId,
            ratePlanId: matched.ratePlanId,
            checkIn,
            checkOut,
            guestCount: Number(guestCount),
            roomCount: Number(roomCount),
            locale,
            expectedTotalFen: matched.totalFen,
          },
        });
        setPreview(previewData);
      }
    } catch {
      setError('hotel.offersFailed');
    } finally {
      setLoading(false);
    }
  }, [merchantId, roomTypeId, offerId, checkIn, checkOut, roomCount, guestCount, locale]);

  useEffect(() => {
    void loadOffer();
  }, [loadOffer]);

  // 已下过单的访客自动回填姓名/电话；只回填空白字段，不覆盖用户已输入的内容。
  useEffect(() => {
    let cancelled = false;
    void apiFetch<{ contact: { name: string | null; phone: string | null } | null }>('/me/contact')
      .then((data) => {
        if (cancelled || !data.contact) return;
        if (data.contact.name) setContactName((current) => (current.trim() ? current : data.contact!.name ?? ''));
        if (data.contact.phone) setContactPhone((current) => (current.trim() ? current : data.contact!.phone ?? ''));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const nights = useMemo(() => preview?.nightly ?? offer?.nightly ?? [], [preview, offer]);
  const totalFen = preview?.currentTotalFen ?? offer?.totalFen ?? 0;

  const submit = async (): Promise<void> => {
    if (!merchantId || !offer) return;
    if (contactName.trim().length === 0) {
      setSubmitError('hotel.bookingNameRequired');
      return;
    }
    if (contactPhone.trim().length === 0) {
      setSubmitError('hotel.bookingPhoneRequired');
      return;
    }
    // 价变且未确认：先让用户看见新价，第二次点击才提交。
    if (preview?.changed && !confirmedNewPrice) {
      setConfirmedNewPrice(true);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      await ensureAnonymousSession(locale);
      const idempotencyKey =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : String(Date.now()) + '-' + Math.random().toString(16).slice(2);
      const created = await apiFetch<{ order: { orderId: string } }>('/hotel-orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: {
          roomTypeId: offer.roomTypeId,
          ratePlanId: offer.ratePlanId,
          checkIn,
          checkOut,
          guestCount: Number(guestCount),
          roomCount: Number(roomCount),
          contactName: contactName.trim() || undefined,
          contactPhone: contactPhone.trim(),
          specialRequests: notes.trim() || undefined,
          arrivalTime: arrivalTime || undefined,
        },
      });
      navigate('/orders/' + created.order.orderId + '?type=hotel');
    } catch {
      setSubmitError('hotel.bookingFailed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell active="stay" testId="hotel-booking">
      <div className="page-head">
        <div className="row-gap10 align-center">
          <button type="button" className="round-btn round-btn--back" aria-label={t('common.back')} onClick={() => navigate(-1)}>
            <Icon name="back" size={17} />
          </button>
          <h1 className="page-title">{t('hotel.bookingTitle')}</h1>
        </div>
      </div>

      {loading ? <p className="ktt-notice">{t('order.loading')}</p> : null}
      {!loading && error ? <p className="ktt-notice">{t(error)}</p> : null}

      {offer ? (
        <div className="col" style={{ gap: 12 }}>
          <div className="card" data-testid="booking-summary">
            <div className="row-between">
              <span className="strong-11">{offer.roomTypeName}</span>
              <span className="meta-9">{offer.ratePlanName}</span>
            </div>
            <span className="meta-9">
              {checkIn} → {checkOut} · {roomCount} {t('hotel.roomCount')} · {guestCount} {t('hotel.guestCount')}
            </span>
            <span className="meta-9">
              {offer.mealType === 'breakfast' ? t('hotel.mealBreakfast') : t('hotel.mealNone')}
              {' · '}
              {offer.paymentMode === 'online_split' ? t('hotel.payOnline') : t('hotel.payAtHotel')}
            </span>
          </div>

          <div className="card" data-testid="booking-nights">
            <span className="section-title sm">{t('hotel.bookingNights')}</span>
            <ul className="ktt-list" style={{ marginTop: 6 }}>
              {nights.map((night) => (
                <li key={night.date} className="row-between">
                  <span className="meta-9">{night.date}</span>
                  <span className="price">{yuan(night.priceFen)}</span>
                </li>
              ))}
            </ul>
            <div className="row-between" style={{ marginTop: 6 }}>
              <span className="strong-11">{t('hotel.total')}</span>
              <span className="price" data-testid="booking-total">{yuan(totalFen)}</span>
            </div>
          </div>

          {preview?.changed ? (
            <div className="ktt-notice" data-testid="booking-price-changed">
              <span className="strong-11">{t('hotel.bookingPriceChanged')}</span>
              <span className="meta-9">
                {yuan(preview.previousTotalFen ?? 0)} → {yuan(preview.currentTotalFen)}
              </span>
            </div>
          ) : null}

          <div className="bx-form">
            <label className="ktt-field">
              <span>{t('hotel.bookingGuestName')} *</span>
              <input value={contactName} onChange={(event) => setContactName(event.target.value)} maxLength={100} data-testid="booking-name" />
            </label>
            <label className="ktt-field">
              <span>{t('hotel.bookingGuestPhone')} *</span>
              <input
                type="tel"
                value={contactPhone}
                onChange={(event) => setContactPhone(event.target.value)}
                maxLength={32}
                data-testid="booking-phone"
              />
            </label>
            <label className="ktt-field">
              <span>{t('hotel.bookingArrival')}</span>
              <input type="time" value={arrivalTime} onChange={(event) => setArrivalTime(event.target.value)} />
            </label>
            <label className="ktt-field">
              <span>{t('hotel.bookingNotes')}</span>
              <input value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={200} />
            </label>
          </div>

          <div className="col" style={{ gap: 4 }}>
            <span className="section-title sm">{t('hotel.bookingPolicy')}</span>
            <span className="meta-9">
              {offer.cancellationPolicyCode === 'non_refundable'
                ? t('hotel.cancelNonRefundable')
                : offer.cancellationPolicyCode === 'free_before_18_local_day_before'
                  ? t('hotel.cancelFreeBefore18')
                  : t('hotel.cancelManualReview')}
            </span>
            <span className="meta-9">{t('hotel.noticePayment')}</span>
          </div>

          {submitError ? <p className="ktt-notice">{t(submitError)}</p> : null}

          <Button
            size="sm"
            disabled={submitting}
            onClick={() => void submit()}
            testId="booking-submit"
          >
            {submitting
              ? t('hotel.bookingSubmitting')
              : preview?.changed && !confirmedNewPrice
                ? t('hotel.bookingConfirm')
                : t('hotel.bookingSubmit')}
          </Button>
        </div>
      ) : null}
    </AppShell>
  );
}
