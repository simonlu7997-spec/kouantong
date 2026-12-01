/**
 * @ktt/alipay-mini / services / orders —— 住宿/代搜订单与支付意图（ARCH_SPEC §7.3）
 *
 * 订单确认、支付意图、订单列表与详情；全部经 /api/v1，访客身份由 Authorization: Bearer 提供。
 */
import { PAY_RETURN_PAGE } from '../config';
import type { QueryValue } from './api';
import { newIdempotencyKey, type ApiClient } from './api';

export interface HotelChoice {
  merchantId: string;
  merchantName: string;
  roomTypeId: string;
  roomTypeName: string;
  nightlyPriceFen: number;
  roomAmountFen: number;
  depositFen: number;
  availableRooms: number;
  capacity: number;
  bedType: string | null;
  distanceMeters: number | null;
  supportsKazakh: boolean;
  supportsRussian: boolean;
  parkingTags: string[];
}

export interface HotelOrder {
  orderId: string;
  orderNo: string;
  merchantId: string;
  roomTypeId: string;
  checkIn: string;
  checkOut: string;
  guestCount: number;
  roomCount: number;
  nightlyPriceFen: number;
  roomAmountFen: number;
  depositFen: number;
  commissionFen: number;
  totalPayableFen: number;
  status: string;
  holdExpiresAt: string | null;
  version: number;
  createdAt: string;
}

export interface PaymentSummary {
  paymentNo: string;
  status: string;
  amountFen: number;
  paidAt: string | null;
}

export interface HotelOrderGetData {
  order: HotelOrder;
  payment: PaymentSummary | null;
  splits: Array<{ recipientType: string; amountFen: number; status: string }>;
}

export interface ShoppingOrder {
  orderId: string;
  orderNo: string;
  totalPayableFen: number;
  status: string;
  paymentMode: 'alipay_split' | 'merchant_direct';
  version: number;
  createdAt: string;
}

export interface ShoppingOrderGetData {
  order: ShoppingOrder;
  payment?: PaymentSummary;
}

export interface PaymentIntent {
  paymentNo: string;
  alipayTradeParams: Record<string, string>;
  expiresAt: string;
}

export interface MyOrderItem {
  orderId: string;
  orderNo: string;
  type: 'hotel' | 'shopping';
  status: string;
  totalPayableFen: number;
  createdAt: string;
}

export interface MyOrdersPage {
  items: MyOrderItem[];
  nextCursor: string | null;
  pageSize: number;
}

export interface HotelAvailabilityInput {
  checkIn: string;
  checkOut: string;
  roomCount: number;
  guestCount: number;
  locale: string;
}

export interface HotelOrderCreateInput {
  roomTypeId: string;
  checkIn: string;
  checkOut: string;
  guestCount: number;
  roomCount: number;
  contactName?: string;
  contactPhone?: string;
  specialRequests?: string;
}

export interface HotelOrderCreateResult {
  order: HotelOrder;
  holdExpiresAt: string;
  paymentRequired: true;
}

/** 订单网关：OrderService 实现该接口，测试可注入内存实现。 */
export interface OrdersGateway {
  createHotelPaymentIntent(orderId: string, returnPath?: string): Promise<PaymentIntent>;
  createShoppingPaymentIntent(orderId: string, returnPath?: string): Promise<PaymentIntent>;
  getHotelOrder(orderId: string): Promise<HotelOrderGetData>;
  getShoppingOrder(orderId: string): Promise<ShoppingOrderGetData>;
}

export interface OrderServiceDeps {
  api: ApiClient;
}

export class OrderService implements OrdersGateway {
  private readonly api: ApiClient;

  constructor(deps: OrderServiceDeps) {
    this.api = deps.api;
  }

  searchHotelAvailability(input: HotelAvailabilityInput): Promise<HotelChoice[]> {
    const query: Record<string, QueryValue> = {
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      roomCount: input.roomCount,
      guestCount: input.guestCount,
      locale: input.locale,
    };
    return this.api
      .get<{ items: HotelChoice[]; inventoryAsOf: string }>('/hotels/availability', query)
      .then((data) => data.items);
  }

  createHotelOrder(input: HotelOrderCreateInput): Promise<HotelOrderCreateResult> {
    return this.api.post<HotelOrderCreateResult>('/hotel-orders', input, {
      idempotencyKey: newIdempotencyKey(),
    });
  }

  getHotelOrder(orderId: string): Promise<HotelOrderGetData> {
    return this.api.get<HotelOrderGetData>('/hotel-orders/' + orderId);
  }

  createHotelPaymentIntent(orderId: string, returnPath: string = PAY_RETURN_PAGE): Promise<PaymentIntent> {
    return this.api.post<PaymentIntent>(
      '/hotel-orders/' + orderId + '/payment-intents',
      { returnPath },
      { idempotencyKey: newIdempotencyKey() },
    );
  }

  listMyOrders(type: 'hotel' | 'shopping', cursor?: string): Promise<MyOrdersPage> {
    const query: Record<string, QueryValue> = { type };
    if (cursor) query.cursor = cursor;
    return this.api.get<MyOrdersPage>('/me/orders', query);
  }

  getShoppingOrder(orderId: string): Promise<ShoppingOrderGetData> {
    return this.api.get<ShoppingOrderGetData>('/shopping-orders/' + orderId);
  }

  createShoppingPaymentIntent(orderId: string, returnPath: string = PAY_RETURN_PAGE): Promise<PaymentIntent> {
    return this.api.post<PaymentIntent>(
      '/shopping-orders/' + orderId + '/payment-intents',
      { returnPath },
      { idempotencyKey: newIdempotencyKey() },
    );
  }
}
