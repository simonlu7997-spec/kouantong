/**
 * @ktt/domain-stay / jobs / hotel-order-confirm-expire —— 到店现付确认超时释放（P0-08）
 * 与支付超时分开：未支付不等于已支付，状态与文案都不能复用。
 */
import type { ClaimedJob, JobHandler } from '@ktt/jobs';
import type { HotelOrderService } from '../application/hotel-order-service.ts';

export const HOTEL_ORDER_CONFIRM_EXPIRE_JOB_TYPE = 'hotel_order_confirm_expire';

export function createHotelOrderConfirmExpireHandler(orders: HotelOrderService): JobHandler {
  return async (payload: unknown, _job: ClaimedJob): Promise<void> => {
    const orderId = payload && typeof payload === 'object' ? (payload as { orderId?: unknown }).orderId : undefined;
    if (typeof orderId === 'string' && orderId.length > 0) {
      await orders.expireUnconfirmedOrder(orderId);
    }
  };
}
