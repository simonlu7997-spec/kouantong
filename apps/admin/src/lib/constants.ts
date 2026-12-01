import type { StaffRole } from './session.ts';

export const ROLE_LABEL: Record<StaffRole, string> = {
  super_admin: '超级管理员',
  operator: '运营专员',
  merchant_admin: '商家管理员',
  merchant_staff: '商家员工',
};

export const MERCHANT_CATEGORY_LABEL: Record<string, string> = {
  hotel: '宾馆',
  restaurant: '餐饮',
  leisure: '休闲',
  shopping_fulfiller: '代搜履约商',
};

export const RECORD_STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  pending_review: '待审核',
  active: '启用',
  suspended: '停用',
  archived: '已归档',
};

export const HOTEL_ORDER_STATUS_LABEL: Record<string, string> = {
  pending_inventory: '待锁库存',
  pending_payment: '待支付',
  paid: '已支付',
  merchant_confirmed: '商家已确认',
  checked_in: '已入住',
  completed: '已完成',
  cancelled: '已取消',
  refund_pending: '退款中',
  refunded: '已退款',
  expired: '已过期',
};

export const SHOPPING_ORDER_STATUS_LABEL: Record<string, string> = {
  pending_quote: '待报价',
  pending_payment: '待支付',
  paid: '已支付',
  merchant_ordering: '商家采购中',
  shipped_to_merchant: '已发往商家',
  received_by_merchant: '商家已收货',
  ready_for_pickup: '待交付',
  delivered: '已交付',
  cancelled: '已取消',
  refund_pending: '退款中',
  refunded: '已退款',
};

export const DISPATCH_STATUS_LABEL: Record<string, string> = {
  pending: '待派单',
  assigned: '已指派',
  accepted: '已接单',
  rejected: '已拒单',
  in_progress: '履约中',
  completed: '已完成',
  cancelled: '已取消',
};

export const PRODUCT_SOURCE_LABEL: Record<string, string> = {
  '1688': '1688',
  taobao: '淘宝',
  pdd: '拼多多',
  jd: '京东',
};

export function statusLabel(map: Record<string, string>, value: string): string {
  return map[value] ?? value;
}
