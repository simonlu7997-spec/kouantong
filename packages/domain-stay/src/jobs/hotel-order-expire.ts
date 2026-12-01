/**
 * @ktt/domain-stay / jobs / hotel-order-expire —— 超时释放任务（ARCH_SPEC Task 10 / §7.7）
 * 队列领取使用 @ktt/jobs 的 FOR UPDATE SKIP LOCKED；handler 只调用领域服务，保持幂等。
 */
import type { ClaimedJob, JobHandler } from '@ktt/jobs';
import type { HotelOrderService } from '../application/hotel-order-service.ts';

export const HOTEL_ORDER_EXPIRE_JOB_TYPE = 'hotel_order_expire';

export function createHotelOrderExpireHandler(orders: HotelOrderService): JobHandler {
  return async (payload: unknown, _job: ClaimedJob): Promise<void> => {
    const orderId = payload && typeof payload === 'object' ? (payload as { orderId?: unknown }).orderId : undefined;
    if (typeof orderId === 'string' && orderId.length > 0) {
      await orders.expireOrder(orderId);
      return;
    }
    await orders.expireDueOrders(20);
  };
}
