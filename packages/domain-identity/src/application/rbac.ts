/**
 * @ktt/domain-identity / application / rbac —— 角色-权限矩阵（ARCH_SPEC §1.3 / §7.4 / §10.7）
 * 权限判定必须在服务端执行；前端隐藏不作为安全边界。
 */
import { KttError } from '@ktt/contracts';
import type { StaffRole } from '../ports/index.ts';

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
  // 访客会员（我的页数据的管理侧对照）
  'admin.visitor.read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const MERCHANT_STAFF: Permission[] = [
  'merchant.profile.read',
  'merchant.order.read',
  'merchant.order.respond',
  'merchant.dispatch.accept',
  'merchant.dashboard.read',
];

const MERCHANT_ADMIN: Permission[] = [
  ...MERCHANT_STAFF,
  'merchant.profile.write',
  'merchant.offering.write',
  'merchant.inventory.write',
];

const OPERATOR: Permission[] = [
  'admin.merchant.read',
  'admin.merchant.write',
  'admin.order.read',
  'admin.order.override',
  'admin.dispatch.assign',
  'admin.catalog.write',
  'admin.conversation.read',
  'admin.analytics.read',
  // v1.0.20：出行模块的资质审核与投诉处理
  'admin.ride.read',
  'admin.ride.write',
  'admin.promotion.read',
  'admin.promotion.write',
  'admin.visitor.read',
];

const SUPER_ADMIN: Permission[] = [...OPERATOR, ...MERCHANT_ADMIN, 'admin.audit.read'];

/** 角色 → 权限集合（ARCH_SPEC §1.3）。 */
export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  merchant_staff: MERCHANT_STAFF,
  merchant_admin: MERCHANT_ADMIN,
  operator: OPERATOR,
  super_admin: SUPER_ADMIN,
};

export interface ActorContext {
  staffUserId: string;
  role: StaffRole;
  merchantId: string | null;
}

export function permissionsForRole(role: StaffRole): readonly Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasPermission(actor: ActorContext, permission: Permission): boolean {
  return permissionsForRole(actor.role).includes(permission);
}

/**
 * 资源级授权：非运营角色只能访问本商家资源（ARCH_SPEC §10.7 "任一越权漏洞阻塞上线"）。
 * resourceMerchantId 为 null 表示平台级资源，仅运营/超管可见。
 */
export function canAccessMerchantResource(
  actor: ActorContext,
  permission: Permission,
  resourceMerchantId: string | null,
): boolean {
  if (!hasPermission(actor, permission)) return false;
  if (actor.role === 'operator' || actor.role === 'super_admin') return true;
  if (resourceMerchantId === null) return false;
  return actor.merchantId !== null && actor.merchantId === resourceMerchantId;
}

export function assertCan(actor: ActorContext, permission: Permission, resourceMerchantId?: string | null): void {
  if (!canAccessMerchantResource(actor, permission, resourceMerchantId ?? actor.merchantId)) {
    throw new KttError('KTT_1002', '权限不足或资源不属于当前商家', {
      permission,
      role: actor.role,
    });
  }
}
