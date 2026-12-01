/**
 * @ktt/domain-payment / jobs / hotel-order-refund —— 住宿订单退款作业（P0-1）。
 *
 * 背景：商家拒单与运营取消只把订单置为 refund_pending，从未调用支付渠道退款，
 * 导致「订单显示退款中、支付宝从未收到退款请求」。
 *
 * 本作业承担唯一的退款执行职责：
 *  - 按业务订单找到支付单（仅 hotel_room）；
 *  - 已退款 / 不可退款状态幂等跳过，不重复调用渠道；
 *  - 调用 PaymentService.refund（内部：refund_pending → 渠道 → refunded → 分账逆向 → 结算回调）。
 *
 * 渠道失败时抛出异常，由 job_queue 按退避重试；订单保持 refund_pending，
 * 不会出现「本地已退、渠道未退」的假成功。
 */
import type { ClaimedJob, JobHandler } from '@ktt/jobs';
import type { PaymentService } from '../application/payment-service.ts';

export const HOTEL_ORDER_REFUND_JOB_TYPE = 'hotel_order_refund';

export type HotelOrderRefundStatus =
  | 'refunded'
  | 'already_refunded'
  | 'skipped_no_payment'
  | 'skipped_not_refundable';

export interface HotelOrderRefundResult {
  orderId: string;
  status: HotelOrderRefundStatus;
  paymentNo: string | null;
  paymentStatus: string | null;
}

export interface HotelOrderRefundHandlerDeps {
  payments: Pick<PaymentService, 'refund' | 'getPaymentForBusinessOrder'>;
}

export interface HotelOrderRefundHandler {
  (payload: unknown, job?: ClaimedJob): Promise<void>;
  run(input: { orderId: string; reason?: string | null }): Promise<HotelOrderRefundResult>;
}

function readOrderId(payload: unknown): string | null {
  if (payload === null || typeof payload !== 'object') return null;
  const value = (payload as { orderId?: unknown }).orderId;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readReason(payload: unknown): string | null {
  if (payload === null || typeof payload !== 'object') return null;
  const value = (payload as { reason?: unknown }).reason;
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function createHotelOrderRefundHandler(deps: HotelOrderRefundHandlerDeps): HotelOrderRefundHandler {
  const run = async (input: { orderId: string; reason?: string | null }): Promise<HotelOrderRefundResult> => {
    const { payment } = await deps.payments.getPaymentForBusinessOrder({
      purpose: 'hotel_room',
      businessOrderId: input.orderId,
    });
    if (!payment) {
      return { orderId: input.orderId, status: 'skipped_no_payment', paymentNo: null, paymentStatus: null };
    }
    if (payment.status === 'refunded') {
      return {
        orderId: input.orderId,
        status: 'already_refunded',
        paymentNo: payment.paymentNo,
        paymentStatus: payment.status,
      };
    }
    // 只有 succeeded / refund_pending 允许退款；其余状态（如 pending、failed）视为不可退。
    if (payment.status !== 'succeeded' && payment.status !== 'refund_pending') {
      return {
        orderId: input.orderId,
        status: 'skipped_not_refundable',
        paymentNo: payment.paymentNo,
        paymentStatus: payment.status,
      };
    }

    await deps.payments.refund({
      paymentNo: payment.paymentNo,
      ...(input.reason ? { reason: input.reason } : {}),
    });
    return {
      orderId: input.orderId,
      status: 'refunded',
      paymentNo: payment.paymentNo,
      paymentStatus: 'refunded',
    };
  };

  const handler: JobHandler = async (payload: unknown): Promise<void> => {
    const orderId = readOrderId(payload);
    if (!orderId) throw new Error('hotel_order_refund_missing_order_id');
    await run({ orderId, reason: readReason(payload) });
  };

  return Object.assign(handler, { run }) as HotelOrderRefundHandler;
}
