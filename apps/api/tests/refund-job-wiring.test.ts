/**
 * 退款作业接线断言（P0-1）：
 * 住宿侧入队用的常量与支付侧注册的 handler 类型必须完全一致，
 * 否则作业会永远停在队列里（类型名漂移是这类问题的典型故障）。
 */
import { describe, expect, it } from 'vitest';
import { HOTEL_ORDER_REFUND_JOB } from '@ktt/domain-stay';
import { HOTEL_ORDER_REFUND_JOB_TYPE } from '@ktt/domain-payment';

describe('退款作业接线', () => {
  it('住宿侧入队常量与支付侧 handler 常量一致', () => {
    expect(HOTEL_ORDER_REFUND_JOB).toBe(HOTEL_ORDER_REFUND_JOB_TYPE);
    expect(HOTEL_ORDER_REFUND_JOB).toBe('hotel_order_refund');
  });
});
