import { describe, expect, it } from 'vitest';
import { createApiClient } from '../miniprogram/services/api';
import { OrderService } from '../miniprogram/services/orders';
import { createRouter, ok, TEST_BASE_URL, VISITOR_ID } from './helpers';

const HOTEL_ORDER = {
  orderId: VISITOR_ID,
  orderNo: 'HT20261008001',
  merchantId: VISITOR_ID,
  roomTypeId: VISITOR_ID,
  checkIn: '2026-10-09',
  checkOut: '2026-10-10',
  guestCount: 1,
  roomCount: 1,
  nightlyPriceFen: 20000,
  roomAmountFen: 20000,
  depositFen: 0,
  commissionFen: 1000,
  totalPayableFen: 20000,
  status: 'pending_payment',
  holdExpiresAt: '2026-10-08T10:15:00.000Z',
  version: 1,
  createdAt: '2026-10-08T10:00:00.000Z',
};

function build() {
  const { host, requests } = createRouter((captured) => {
    if (captured.path === '/api/v1/hotels/availability') return ok({ items: [], inventoryAsOf: '2026-10-08T10:00:00Z' });
    if (captured.path === '/api/v1/hotel-orders') {
      return ok({ order: HOTEL_ORDER, holdExpiresAt: HOTEL_ORDER.holdExpiresAt, paymentRequired: true });
    }
    if (captured.path === '/api/v1/hotel-orders/' + VISITOR_ID) {
      return ok({ order: HOTEL_ORDER, payment: null, splits: [] });
    }
    if (captured.path === '/api/v1/hotel-orders/' + VISITOR_ID + '/payment-intents') {
      return ok({ paymentNo: 'P1', alipayTradeParams: { tradeNo: 'T1' }, expiresAt: '2026-10-08T10:15:00Z' });
    }
    if (captured.path === '/api/v1/me/orders') {
      return ok({ items: [{ orderId: VISITOR_ID, orderNo: 'HT1', type: 'hotel', status: 'paid', totalPayableFen: 20000, createdAt: '2026-10-08T10:00:00Z' }], nextCursor: null, pageSize: 20 });
    }
    if (captured.path === '/api/v1/shopping-orders/' + VISITOR_ID) {
      return ok({ order: { orderId: VISITOR_ID, orderNo: 'SH1', totalPayableFen: 100, status: 'pending_payment', paymentMode: 'alipay_split', version: 1, createdAt: '2026-10-08T10:00:00Z' } });
    }
    if (captured.path === '/api/v1/shopping-orders/' + VISITOR_ID + '/payment-intents') {
      return ok({ paymentNo: 'P2', alipayTradeParams: { orderStr: 'biz' }, expiresAt: '2026-10-08T10:15:00Z' });
    }
    return null;
  });
  const api = createApiClient({ host, baseUrl: TEST_BASE_URL });
  return { orders: new OrderService({ api }), requests };
}

describe('订单服务（§7.3）', () => {
  it('searchHotelAvailability：查询参数完整', async () => {
    const { orders, requests } = build();
    const items = await orders.searchHotelAvailability({ checkIn: '2026-10-09', checkOut: '2026-10-10', roomCount: 1, guestCount: 2, locale: 'kk-KZ' });
    expect(items).toEqual([]);
    const q = requests[0]!.query;
    expect(q.get('checkIn')).toBe('2026-10-09');
    expect(q.get('guestCount')).toBe('2');
    expect(q.get('locale')).toBe('kk-KZ');
  });

  it('createHotelOrder：带幂等键，返回订单', async () => {
    const { orders, requests } = build();
    const result = await orders.createHotelOrder({ roomTypeId: VISITOR_ID, checkIn: '2026-10-09', checkOut: '2026-10-10', guestCount: 1, roomCount: 1 });
    expect(result.order.orderNo).toBe('HT20261008001');
    expect((requests[0]!.headers['Idempotency-Key'] ?? '').length).toBeGreaterThanOrEqual(16);
  });

  it('createHotelPaymentIntent：POST returnPath', async () => {
    const { orders, requests } = build();
    const intent = await orders.createHotelPaymentIntent(VISITOR_ID, 'pages/pay-result/index');
    expect(intent.paymentNo).toBe('P1');
    expect(intent.alipayTradeParams.tradeNo).toBe('T1');
    expect(requests[0]!.data).toEqual({ returnPath: 'pages/pay-result/index' });
  });

  it('listMyOrders：type/cursor 透传，返回分页', async () => {
    const { orders, requests } = build();
    const page = await orders.listMyOrders('hotel');
    expect(page.items[0]?.orderNo).toBe('HT1');
    expect(requests[0]!.query.get('type')).toBe('hotel');
  });

  it('shopping 支付意图走 /shopping-orders/:id/payment-intents', async () => {
    const { orders, requests } = build();
    await orders.createShoppingPaymentIntent(VISITOR_ID);
    expect(requests[0]!.path).toBe('/api/v1/shopping-orders/' + VISITOR_ID + '/payment-intents');
  });
});
