/**
 * 退款作业单测（P0-1）：只对可退状态调用渠道退款，其余幂等跳过。
 */
import { describe, expect, it } from 'vitest';
import {
  HOTEL_ORDER_REFUND_JOB_TYPE,
  createHotelOrderRefundHandler,
} from '../src/jobs/hotel-order-refund.ts';

function makeDeps(payment: { paymentNo: string; status: string } | null) {
  const calls: Array<{ paymentNo: string; reason?: string }> = [];
  return {
    calls,
    deps: {
      payments: {
        async getPaymentForBusinessOrder() {
          return { payment, splits: [] } as never;
        },
        async refund(input: { paymentNo: string; reason?: string }) {
          calls.push(input);
          return { status: 'succeeded' } as never;
        },
      },
    },
  };
}

describe('hotel_order_refund handler', () => {
  it('作业类型常量与住宿侧保持一致（' + HOTEL_ORDER_REFUND_JOB_TYPE + '）', () => {
    expect(HOTEL_ORDER_REFUND_JOB_TYPE).toBe('hotel_order_refund');
  });

  it('succeeded 状态：调用一次渠道退款并返回 refunded', async () => {
    const { calls, deps } = makeDeps({ paymentNo: 'HT-1', status: 'succeeded' });
    const handler = createHotelOrderRefundHandler(deps as never);

    const result = await handler.run({ orderId: 'order-1', reason: '商家拒单' });

    expect(result).toMatchObject({ status: 'refunded', paymentNo: 'HT-1' });
    expect(calls).toEqual([{ paymentNo: 'HT-1', reason: '商家拒单' }]);
  });

  it('refund_pending 状态：重试时继续调用（渠道侧幂等由 outRequestNo 保证）', async () => {
    const { calls, deps } = makeDeps({ paymentNo: 'HT-2', status: 'refund_pending' });
    const handler = createHotelOrderRefundHandler(deps as never);

    const result = await handler.run({ orderId: 'order-2' });

    expect(result.status).toBe('refunded');
    expect(calls).toHaveLength(1);
  });

  it('已退款：不再调用渠道', async () => {
    const { calls, deps } = makeDeps({ paymentNo: 'HT-3', status: 'refunded' });
    const handler = createHotelOrderRefundHandler(deps as never);

    const result = await handler.run({ orderId: 'order-3' });

    expect(result.status).toBe('already_refunded');
    expect(calls).toHaveLength(0);
  });

  it('无支付单或不支持的状态：跳过且不调用渠道', async () => {
    const none = makeDeps(null);
    expect(await createHotelOrderRefundHandler(none.deps as never).run({ orderId: 'o' })).toMatchObject({
      status: 'skipped_no_payment',
    });
    expect(none.calls).toHaveLength(0);

    const pending = makeDeps({ paymentNo: 'HT-4', status: 'pending' });
    expect(await createHotelOrderRefundHandler(pending.deps as never).run({ orderId: 'o' })).toMatchObject({
      status: 'skipped_not_refundable',
    });
    expect(pending.calls).toHaveLength(0);
  });

  it('作业入口：缺 orderId 显式失败（进入队列重试而不是静默成功）', async () => {
    const { deps } = makeDeps({ paymentNo: 'HT-5', status: 'succeeded' });
    const handler = createHotelOrderRefundHandler(deps as never);

    await expect(handler({})).rejects.toThrow('hotel_order_refund_missing_order_id');
  });
});
