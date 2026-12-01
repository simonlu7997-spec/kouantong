/**
 * @ktt/h5 / pages / HotelPage —— 住宿流程：日期 → GET /hotels/availability → POST /hotel-orders → 跳订单状态。
 */
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Field } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { apiFetch, newClientMessageId, type HotelChoice, type HotelOrder } from '../lib/api.ts';
import { H5_ANALYTICS_EVENT, track } from '../lib/analytics.ts';
import { ResultMap } from '../components/ResultMap.tsx';
import { collectMapItems, type MapResultItem } from '../lib/map-results.ts';
import { openNavigationForItem } from '../lib/navigation.ts';
import { Icon } from '../components/Icon.tsx';
import { TabBar } from '../components/TabBar.tsx';

function isoDate(offsetDays: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

export function HotelPage() {
  const { locale, t } = useLocale();
  const navigate = useNavigate();
  const [checkIn, setCheckIn] = useState(isoDate(1));
  const [checkOut, setCheckOut] = useState(isoDate(2));
  const [guestCount, setGuestCount] = useState('1');
  const [roomCount, setRoomCount] = useState('1');
  const [items, setItems] = useState<HotelChoice[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const search = async () => {
    setLoading(true);
    setError(null);
    try {
      const query =
        '?checkIn=' + checkIn + '&checkOut=' + checkOut + '&roomCount=' + roomCount +
        '&guestCount=' + guestCount + '&locale=' + locale;
      const data = await apiFetch<{ items: HotelChoice[] }>('/hotels/availability' + query);
      setItems(data.items);
      track(H5_ANALYTICS_EVENT.candidatesPresented, { category: 'hotel', candidateCount: data.items.length });
    } catch {
      setError(t('chat.errorGeneric'));
    } finally {
      setLoading(false);
    }
  };

  const book = async (choice: HotelChoice) => {
    setLoading(true);
    setError(null);
    try {
      const order = await apiFetch<{ order: HotelOrder }>('/hotel-orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': newClientMessageId() },
        body: {
          roomTypeId: choice.roomTypeId,
          checkIn,
          checkOut,
          guestCount: Number(guestCount),
          roomCount: Number(roomCount),
        },
      });
      track(H5_ANALYTICS_EVENT.orderCreated, {
        category: 'hotel',
        orderId: order.order.orderId,
        amountFen: order.order.totalPayableFen,
      });
      navigate('/orders/' + order.order.orderId);
    } catch {
      setError(t('chat.errorGeneric'));
    } finally {
      setLoading(false);
    }
  };

  // §7.3：这里传**全量**可上图候选（含同一酒店多个房型），由 ResultMap 自己按 merchantId 去重 marker；
  // 页面若先 dedupe，选中第二个房型时 ResultMap 就找不到该房型 id，marker 无法联动。
  const mapItems = useMemo(
    () =>
      collectMapItems(
        (items ?? []).map((choice) => ({
          id: choice.roomTypeId,
          kind: 'hotel',
          name: choice.merchantName,
          merchantId: choice.merchantId,
          location: choice.location,
        })),
      ),
    [items],
  );

  const navItemOf = (choice: HotelChoice): MapResultItem | null => {
    const location = choice.location;
    if (!location) return null;
    return {
      id: choice.roomTypeId,
      merchantId: choice.merchantId,
      name: choice.merchantName,
      latitude: location.latitude,
      longitude: location.longitude,
      addressText: location.addressText,
    };
  };

  return (
    <div className="ktt-app bx-app" data-testid="hotel-page">
      <div className="bx-screen">
        <div className="page-head">
          <div className="row-gap10 align-center">
            <button type="button" className="round-btn round-btn--back" aria-label={t('common.back')} onClick={() => navigate('/')}>
              <Icon name="back" size={17} />
            </button>
            <div className="col">
              <h1 className="page-title">{t('hotel.title')}</h1>
              <span className="page-sub">{t('cards.hotel.desc')}</span>
            </div>
          </div>
          <button type="button" className="round-btn" aria-label={t('hotel.search')} onClick={() => void search()}>
            <Icon name="search" size={17} />
          </button>
        </div>

        <div className="content pad0">
          <div className="bx-form">
            <Field label={t('hotel.checkIn')} value={checkIn} type="date" onChange={setCheckIn} testId="hotel-checkin" />
            <Field label={t('hotel.checkOut')} value={checkOut} type="date" onChange={setCheckOut} testId="hotel-checkout" />
            <div className="row-gap10">
              <div className="flex1">
                <Field label={t('hotel.guestCount')} value={guestCount} type="number" min="1" onChange={setGuestCount} testId="hotel-guests" />
              </div>
              <div className="flex1">
                <Field label={t('hotel.roomCount')} value={roomCount} type="number" min="1" onChange={setRoomCount} testId="hotel-rooms" />
              </div>
            </div>
            <button
              type="button"
              className="primary-btn"
              data-testid="hotel-search"
              disabled={loading}
              onClick={() => void search()}
            >
              {loading ? t('hotel.loading') : t('hotel.search')}
            </button>
          </div>

          <div className="trust-strip">
            <Icon name="shield" size={14} />
            <span>{t('hotel.trust')}</span>
          </div>

          {error ? <p className="ktt-notice">{error}</p> : null}
          {items && items.length === 0 ? <div className="ktt-notice">{t('hotel.empty')}</div> : null}

          {mapItems.length > 0 ? (
            <ResultMap
              items={mapItems}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onNavigate={(item) => openNavigationForItem(item)}
              t={t}
              testId="hotel-map"
            />
          ) : null}

          {items && items.length > 0 ? (
            <ul className="ktt-list" data-testid="hotel-results">
              {items.map((choice) => (
                <li key={choice.roomTypeId}>
                  <div className="card hotel-card">
                    <button
                      type="button"
                      className={
                        'hotel-card__main' + (selectedId === choice.roomTypeId ? ' ktt-card--selected' : '')
                      }
                      data-testid={'hotel-card-' + choice.roomTypeId}
                      aria-pressed={selectedId === choice.roomTypeId}
                      onClick={() => setSelectedId(choice.roomTypeId)}
                    >
                      <span className="ph ph-86" aria-hidden="true">
                        <span>{choice.merchantName}</span>
                      </span>
                      <span className="col flex1">
                        <span className="strong-13">{choice.merchantName}</span>
                        <span className="meta-9">{choice.roomTypeName}</span>
                        <span className="price-row">
                          <span className="price">
                            ¥{(choice.nightlyPriceFen / 100).toFixed(2)}
                            <span className="unit">/{t('hotel.perNight')}</span>
                          </span>
                          <span className="dist">
                            {t('hotel.total')} ¥{(choice.roomAmountFen / 100).toFixed(2)}
                          </span>
                        </span>
                      </span>
                    </button>
                    <div className="bx-card-actions">
                      <Button size="sm" disabled={loading} onClick={() => void book(choice)}>
                        {t('hotel.book')}
                      </Button>
                      {choice.location ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          testId={'hotel-nav-' + choice.roomTypeId}
                          onClick={() => {
                            const item = navItemOf(choice);
                            if (item) openNavigationForItem(item);
                          }}
                        >
                          {t('map.navigate')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <TabBar active="stay" />
      </div>
    </div>
  );
}
