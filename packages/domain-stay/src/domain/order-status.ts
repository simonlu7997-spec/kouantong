/**
 * @ktt/domain-stay / domain / order-status —— 住宿订单状态机（ARCH_SPEC §7.7）
 * 非法迁移显式拒绝（KTT_2003），不做静默降级。
 */
import { KttError } from '@ktt/contracts';
import type { HotelOrderStatus } from '../ports/index.ts';

export const TERMINAL_STATUSES: readonly HotelOrderStatus[] = ['completed', 'cancelled', 'refunded', 'expired'] as const;

/** 逐条落 ARCH_SPEC §7.7 住宿订单状态机。 */
export const HOTEL_ORDER_TRANSITIONS: Record<HotelOrderStatus, readonly HotelOrderStatus[]> = {
  pending_inventory: ['pending_payment'],
  pending_payment: ['paid', 'expired', 'cancelled'],
  // 到店现付：未支付，等商家确认；超时或商家拒单直接取消并释放库存。
  pending_merchant_confirmation: ['merchant_confirmed', 'cancelled', 'expired'],
  paid: ['merchant_confirmed', 'cancelled', 'refund_pending'],
  merchant_confirmed: ['checked_in', 'refund_pending'],
  checked_in: ['completed'],
  completed: [],
  cancelled: [],
  refund_pending: ['refunded'],
  refunded: [],
  expired: [],
};

export function canTransition(from: HotelOrderStatus, to: HotelOrderStatus): boolean {
  return HOTEL_ORDER_TRANSITIONS[from].includes(to);
}

export function assertTransition(from: HotelOrderStatus, to: HotelOrderStatus): void {
  if (!canTransition(from, to)) {
    throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from, to });
  }
}

export function isTerminal(status: HotelOrderStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}
