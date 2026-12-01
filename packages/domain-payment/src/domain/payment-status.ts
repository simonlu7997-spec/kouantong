/**
 * @ktt/domain-payment / domain / payment-status —— 支付单与分账状态机（ARCH_SPEC §6.2 / §7.7）
 * 非法迁移显式拒绝（KTT_2003）；重复通知通过条件更新天然幂等。
 */
import { KttError } from '@ktt/contracts';
import type { PaymentStatus, SplitStatus } from '../ports/index.ts';

export const PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'created',
  'pending',
  'succeeded',
  'failed',
  'closed',
  'refund_pending',
  'refunded',
] as const;

export const TERMINAL_PAYMENT_STATUSES: readonly PaymentStatus[] = ['failed', 'closed', 'refunded'] as const;

/** 支付单状态迁移（created -> pending -> succeeded -> refund_pending -> refunded）。 */
export const PAYMENT_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  created: ['pending', 'succeeded', 'failed', 'closed'],
  pending: ['succeeded', 'failed', 'closed'],
  succeeded: ['refund_pending'],
  refund_pending: ['refunded', 'succeeded'],
  refunded: [],
  failed: [],
  closed: [],
};

export function canTransitionPayment(from: PaymentStatus, to: PaymentStatus): boolean {
  return PAYMENT_TRANSITIONS[from].includes(to);
}

export function assertPaymentTransition(from: PaymentStatus, to: PaymentStatus): void {
  if (!canTransitionPayment(from, to)) {
    throw new KttError('KTT_2003', '当前支付单状态不允许该操作', { from, to });
  }
}

/** 分账状态迁移（pending -> processing -> succeeded -> reversed）。 */
export const SPLIT_TRANSITIONS: Record<SplitStatus, readonly SplitStatus[]> = {
  pending: ['processing', 'failed'],
  processing: ['succeeded', 'failed'],
  failed: ['processing'],
  succeeded: ['reversed'],
  reversed: [],
};

export function canTransitionSplit(from: SplitStatus, to: SplitStatus): boolean {
  return SPLIT_TRANSITIONS[from].includes(to);
}

export function assertSplitTransition(from: SplitStatus, to: SplitStatus): void {
  if (!canTransitionSplit(from, to)) {
    throw new KttError('KTT_2003', '当前分账状态不允许该操作', { from, to });
  }
}

/**
 * 支付宝 trade_status -> 支付单是否成功。
 * TRADE_SUCCESS / TRADE_FINISHED 视为已成功；其余为进行中/终止。
 */
export function isSuccessfulTradeStatus(tradeStatus: string): boolean {
  return tradeStatus === 'TRADE_SUCCESS' || tradeStatus === 'TRADE_FINISHED';
}

export function isClosedTradeStatus(tradeStatus: string): boolean {
  return tradeStatus === 'TRADE_CLOSED';
}

/** 支付宝 refund_status -> 是否退款成功。 */
export function isSuccessfulRefundStatus(refundStatus: string | null | undefined): boolean {
  return refundStatus === 'REFUND_SUCCESS' || refundStatus === 'SUCCESS';
}
