/**
 * @ktt/domain-shopping / domain / order-status —— 代搜订单与派单状态机（ARCH_SPEC §7.7）
 * 非法迁移显式拒绝（KTT_2003），不做静默降级。
 */
import { KttError } from '@ktt/contracts';
import type { DispatchStatus, ShoppingOrderStatus, ShoppingRequestStatus } from '../ports/index.ts';

/** ARCH_SPEC §7.7 代搜订单状态机，逐条落地。 */
export const SHOPPING_ORDER_TRANSITIONS: Record<ShoppingOrderStatus, readonly ShoppingOrderStatus[]> = {
  pending_quote: ['pending_payment', 'cancelled'],
  pending_payment: ['paid', 'cancelled'],
  paid: ['merchant_ordering', 'refund_pending'],
  merchant_ordering: ['shipped_to_merchant', 'refund_pending'],
  shipped_to_merchant: ['received_by_merchant', 'refund_pending'],
  received_by_merchant: ['ready_for_pickup', 'refund_pending'],
  ready_for_pickup: ['delivered', 'refund_pending'],
  delivered: [],
  cancelled: [],
  refund_pending: ['refunded'],
  refunded: [],
};

/** 派单状态机：pending -> assigned -> accepted/rejected；accepted -> in_progress -> completed。 */
export const DISPATCH_TRANSITIONS: Record<DispatchStatus, readonly DispatchStatus[]> = {
  pending: ['assigned', 'cancelled'],
  assigned: ['accepted', 'rejected', 'cancelled'],
  accepted: ['in_progress', 'completed', 'cancelled'],
  rejected: ['assigned', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

/** 需求状态机。 */
export const SHOPPING_REQUEST_TRANSITIONS: Record<ShoppingRequestStatus, readonly ShoppingRequestStatus[]> = {
  clarifying: ['searching', 'cancelled'],
  searching: ['quoted', 'cancelled'],
  quoted: ['searching', 'selected', 'cancelled'],
  selected: ['dispatched', 'cancelled'],
  dispatched: ['closed', 'cancelled'],
  closed: [],
  cancelled: [],
};

export function canOrderTransition(from: ShoppingOrderStatus, to: ShoppingOrderStatus): boolean {
  return SHOPPING_ORDER_TRANSITIONS[from].includes(to);
}

export function assertOrderTransition(from: ShoppingOrderStatus, to: ShoppingOrderStatus): void {
  if (!canOrderTransition(from, to)) {
    throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from, to });
  }
}

export function canDispatchTransition(from: DispatchStatus, to: DispatchStatus): boolean {
  return DISPATCH_TRANSITIONS[from].includes(to);
}

export function canRequestTransition(from: ShoppingRequestStatus, to: ShoppingRequestStatus): boolean {
  return SHOPPING_REQUEST_TRANSITIONS[from].includes(to);
}
