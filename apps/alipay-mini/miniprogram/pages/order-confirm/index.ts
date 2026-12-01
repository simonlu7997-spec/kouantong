/**
 * pages/order-confirm —— 订单确认（住宿）：核对明细 → POST /hotel-orders → 跳支付
 * 入口 query：roomTypeId, checkIn, checkOut, guestCount, roomCount, merchantName, roomTypeName, nightlyPriceFen, depositFen
 */
import { createTranslator } from '@ktt/i18n';
import type { KttApp } from '../../services/index';

interface OrderConfirmData {
  title: string;
  merchantName: string;
  roomTypeName: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  guestCount: number;
  roomCount: number;
  totalText: string;
  totalLabel: string;
  confirmLabel: string;
  holdNotice: string;
  loading: boolean;
  error: string;
}

interface OrderConfirmPage {
  data: OrderConfirmData;
  onLoad(query: Record<string, string | undefined>): void;
  onConfirm(): void;
}

const params = {
  roomTypeId: '',
  checkIn: '',
  checkOut: '',
  guestCount: 1,
  roomCount: 1,
  nightlyPriceFen: 0,
  depositFen: 0,
};

function nightsBetween(checkIn: string, checkOut: string): number {
  const start = Date.parse(checkIn + 'T00:00:00Z');
  const end = Date.parse(checkOut + 'T00:00:00Z');
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 1;
  return Math.max(1, Math.round((end - start) / 86400000));
}

function fen(value: number): string {
  return '¥' + (value / 100).toFixed(2);
}

Page<OrderConfirmPage>({
  data: {
    title: '',
    merchantName: '',
    roomTypeName: '',
    checkIn: '',
    checkOut: '',
    nights: 1,
    guestCount: 1,
    roomCount: 1,
    totalText: '',
    totalLabel: '',
    confirmLabel: '',
    holdNotice: '',
    loading: false,
    error: '',
  },
  onLoad(query) {
    const app = getApp<KttApp>();
    const t = createTranslator(app.services.store.getLocale());
    params.roomTypeId = query.roomTypeId ?? '';
    params.checkIn = query.checkIn ?? '';
    params.checkOut = query.checkOut ?? '';
    params.guestCount = Number(query.guestCount ?? '1') || 1;
    params.roomCount = Number(query.roomCount ?? '1') || 1;
    params.nightlyPriceFen = Number(query.nightlyPriceFen ?? '0') || 0;
    params.depositFen = Number(query.depositFen ?? '0') || 0;
    const nights = nightsBetween(params.checkIn, params.checkOut);
    const total = params.nightlyPriceFen * params.roomCount * nights + params.depositFen;
    this.setData({
      title: t('hotel.title'),
      merchantName: query.merchantName ?? '',
      roomTypeName: query.roomTypeName ?? '',
      checkIn: params.checkIn,
      checkOut: params.checkOut,
      nights,
      guestCount: params.guestCount,
      roomCount: params.roomCount,
      totalLabel: t('order.amount'),
      totalText: fen(total),
      confirmLabel: t('common.confirm'),
      holdNotice: t('hotel.orderCreated'),
    });
  },
  onConfirm() {
    const app = getApp<KttApp>();
    const locale = app.services.store.getLocale();
    const t = createTranslator(locale);
    this.setData({ loading: true, error: '' });
    app.services.auth
      .ensure(locale)
      .then(() =>
        app.services.orders.createHotelOrder({
          roomTypeId: params.roomTypeId,
          checkIn: params.checkIn,
          checkOut: params.checkOut,
          guestCount: params.guestCount,
          roomCount: params.roomCount,
        }),
      )
      .then((result) => {
        this.setData({ loading: false });
        app.services.host.redirectTo(
          'pages/pay-result/index?type=hotel&orderId=' + result.order.orderId + '&autoPay=1',
        );
      })
      .catch(() => {
        this.setData({ loading: false, error: t('chat.errorGeneric') });
      });
  },
});
