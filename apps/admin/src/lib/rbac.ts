/**
 * 管理端 RBAC（ARCH_SPEC §1.3 / §7.4 / §10.7）。
 * 与 @ktt/domain-identity 的角色-权限矩阵保持一致；前端隐藏不作为安全边界，
 * 服务端 requirePermission / requireMerchantScope 仍是最终裁决者。
 */
import type { StaffRole } from './session.ts';

export const PERMISSIONS = [
  'merchant.profile.read',
  'merchant.profile.write',
  'merchant.offering.write',
  'merchant.inventory.write',
  'merchant.order.read',
  'merchant.order.respond',
  'merchant.dispatch.accept',
  'merchant.dashboard.read',
  'admin.merchant.read',
  'admin.merchant.write',
  'admin.order.read',
  'admin.order.override',
  'admin.dispatch.assign',
  'admin.catalog.write',
  'admin.conversation.read',
  'admin.analytics.read',
  'admin.audit.read',
  'admin.ride.read',
  'admin.ride.write',
  'admin.promotion.read',
  'admin.promotion.write',
  'admin.visitor.read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const MERCHANT_STAFF: readonly Permission[] = [
  'merchant.profile.read',
  'merchant.order.read',
  'merchant.order.respond',
  'merchant.dispatch.accept',
  'merchant.dashboard.read',
];

const MERCHANT_ADMIN: readonly Permission[] = [
  ...MERCHANT_STAFF,
  'merchant.profile.write',
  'merchant.offering.write',
  'merchant.inventory.write',
];

const OPERATOR: readonly Permission[] = [
  'admin.merchant.read',
  'admin.merchant.write',
  'admin.order.read',
  'admin.order.override',
  'admin.dispatch.assign',
  'admin.catalog.write',
  'admin.conversation.read',
  'admin.analytics.read',
  'admin.ride.read',
  'admin.ride.write',
  'admin.promotion.read',
  'admin.promotion.write',
  'admin.visitor.read',
];

const SUPER_ADMIN: readonly Permission[] = [...OPERATOR, ...MERCHANT_ADMIN, 'admin.audit.read'];

export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  merchant_staff: MERCHANT_STAFF,
  merchant_admin: MERCHANT_ADMIN,
  operator: OPERATOR,
  super_admin: SUPER_ADMIN,
};

export function permissionsForRole(role: StaffRole): readonly Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasPermission(role: StaffRole, permission: Permission): boolean {
  return permissionsForRole(role).includes(permission);
}

export function isPlatformRole(role: StaffRole): boolean {
  return role === 'operator' || role === 'super_admin';
}

/**
 * 资源级授权：非运营角色只能访问本商家资源；resourceMerchantId 为 null 表示平台级资源。
 * 与 packages/domain-identity 的 canAccessMerchantResource 同构。
 */
export function canAccessMerchantResource(
  role: StaffRole,
  merchantId: string | null,
  permission: Permission,
  resourceMerchantId: string | null,
): boolean {
  if (!hasPermission(role, permission)) return false;
  if (isPlatformRole(role)) return true;
  if (resourceMerchantId === null) return false;
  return merchantId !== null && merchantId === resourceMerchantId;
}

export interface NavItem {
  key: string;
  path: string;
  label: string;
  permission: Permission;
  /**
   * 仅这些商家类别可见（缺省 = 所有类别可见）。
   * 只在能确定 merchantCategory 时生效：类别未知时不做裁剪，避免误伤。
   */
  categories?: readonly string[];
}

export const NAV_ITEMS: readonly NavItem[] = [
  { key: 'dashboard', path: '/dashboard', label: '看板', permission: 'admin.analytics.read' },
  { key: 'merchants', path: '/merchants', label: '商家库', permission: 'admin.merchant.read' },
  { key: 'merchant-review', path: '/merchant-review', label: '商家复核', permission: 'admin.merchant.write' },
  { key: 'promotions', path: '/promotions', label: '推广投放', permission: 'admin.promotion.read' },
  { key: 'orders', path: '/orders', label: '订单管理', permission: 'admin.order.read' },
  { key: 'hotel-ops', path: '/hotel-ops', label: '住宿运营', permission: 'admin.merchant.read' },
  { key: 'dispatch', path: '/dispatch', label: '代搜派单', permission: 'admin.dispatch.assign' },
  { key: 'products', path: '/products', label: '商品池', permission: 'admin.catalog.write' },
  { key: 'jd-union', path: '/jd-union', label: '京东返点对账', permission: 'admin.order.read' },
  { key: 'conversations', path: '/conversations', label: '对话日志', permission: 'admin.conversation.read' },
  { key: 'visitors', path: '/visitors', label: '访客会员', permission: 'admin.visitor.read' },
  { key: 'ride-vehicles', path: '/ride-vehicles', label: '出行车辆', permission: 'admin.ride.read' },
  { key: 'ride-complaints', path: '/ride-complaints', label: '出行投诉', permission: 'admin.ride.read' },
  { key: 'audit', path: '/audit-logs', label: '审计日志', permission: 'admin.audit.read' },
  { key: 'merchant-profile', path: '/merchant/profile', label: '商家资料', permission: 'merchant.profile.read' },
  { key: 'merchant-checkup', path: '/merchant/checkup', label: '资料自检', permission: 'merchant.profile.read' },
  // 房型/房态是住宿专属（餐饮、休闲、代购商家没有房态概念）。
  { key: 'merchant-inventory', path: '/merchant/inventory', label: '房态维护', permission: 'merchant.inventory.write', categories: ['hotel'] },
  { key: 'merchant-inventory-batch', path: '/merchant/inventory/batch', label: '房态批量模板', permission: 'merchant.inventory.write', categories: ['hotel'] },
  { key: 'merchant-rate-plans', path: '/merchant/rate-plans', label: '价格方案', permission: 'merchant.inventory.write', categories: ['hotel'] },
  { key: 'merchant-offerings', path: '/merchant/offerings', label: '菜单/服务', permission: 'merchant.offering.write', categories: ['restaurant', 'leisure'] },
  { key: 'merchant-orders', path: '/merchant/orders', label: '订单处理', permission: 'merchant.order.read' },
  { key: 'merchant-dispatch', path: '/merchant/dispatch', label: '接单/派单', permission: 'merchant.dispatch.accept' },
  { key: 'merchant-dashboard', path: '/merchant/dashboard', label: '经营看板', permission: 'merchant.dashboard.read' },
];

/**
 * 按「角色权限 + 商家类别」裁剪导航。
 *
 * merchantCategory 为 null/undefined 时不做类别过滤（保持旧行为）：只有当确实知道类别、
 * 且菜单声明了 categories 时才裁剪。前端隐藏不是安全边界，服务端 RBAC 仍是最终裁决者。
 */
export function navForActor(role: StaffRole, merchantCategory?: string | null): readonly NavItem[] {
  return NAV_ITEMS.filter((item) => {
    if (!hasPermission(role, item.permission)) return false;
    if (item.categories && merchantCategory) return item.categories.includes(merchantCategory);
    return true;
  });
}

export function navForRole(role: StaffRole): readonly NavItem[] {
  return navForActor(role, null);
}

export function defaultPathForRole(role: StaffRole): string {
  return navForRole(role)[0]?.path ?? '/login';
}
