/**
 * @ktt/domain-stay / jobs / hotel-order-auto-complete —— 离店日已过自动完成（P2-06）。
 * 幂等：重复执行只处理仍为 checked_in 的订单。
 */
import type { ClaimedJob, JobHandler } from '@ktt/jobs';
import type { HotelOrderService } from '../application/hotel-order-service.ts';

export const HOTEL_ORDER_AUTO_COMPLETE_JOB_TYPE = 'hotel_order_auto_complete';

export function createHotelOrderAutoCompleteHandler(orders: HotelOrderService): JobHandler {
  return async (_payload: unknown, _job: ClaimedJob): Promise<void> => {
    await orders.autoCompleteDueOrders(50);
  };
}
