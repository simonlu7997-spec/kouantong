import { describe, expect, it } from 'vitest';
import { KttError } from '@ktt/contracts';
import {
  PERMISSIONS,
  ROLE_PERMISSIONS,
  assertCan,
  canAccessMerchantResource,
  hasPermission,
  permissionsForRole,
  type ActorContext,
} from '../src/application/rbac.ts';

const merchantId = '11111111-1111-4111-8111-111111111111';
const otherMerchantId = '22222222-2222-4222-8222-222222222222';

const staff: ActorContext = { staffUserId: 's1', role: 'merchant_staff', merchantId };
const merchantAdmin: ActorContext = { staffUserId: 's2', role: 'merchant_admin', merchantId };
const operator: ActorContext = { staffUserId: 's3', role: 'operator', merchantId: null };
const superAdmin: ActorContext = { staffUserId: 's4', role: 'super_admin', merchantId: null };

describe('RBAC 角色-权限矩阵（ARCH_SPEC §1.3 / §10.7）', () => {
  it('四个角色的权限集合互不相同且均为合法权限', () => {
    for (const role of ['merchant_staff', 'merchant_admin', 'operator', 'super_admin'] as const) {
      const permissions = permissionsForRole(role);
      expect(permissions.length).toBeGreaterThan(0);
      for (const permission of permissions) expect(PERMISSIONS).toContain(permission);
    }
    expect(ROLE_PERMISSIONS.merchant_staff.length).toBeLessThan(ROLE_PERMISSIONS.merchant_admin.length);
    expect(ROLE_PERMISSIONS.super_admin).toContain('admin.audit.read');
    expect(ROLE_PERMISSIONS.operator).not.toContain('admin.audit.read');
  });

  it('商家员工不能写商家资料，商家管理员可以', () => {
    expect(hasPermission(staff, 'merchant.profile.write')).toBe(false);
    expect(hasPermission(merchantAdmin, 'merchant.profile.write')).toBe(true);
  });

  it('越权访问其他商家资源一律拒绝（merchant scope 强制）', () => {
    expect(canAccessMerchantResource(staff, 'merchant.order.read', merchantId)).toBe(true);
    expect(canAccessMerchantResource(staff, 'merchant.order.read', otherMerchantId)).toBe(false);
    expect(canAccessMerchantResource(staff, 'merchant.order.read', null)).toBe(false);
    expect(canAccessMerchantResource(operator, 'admin.order.read', otherMerchantId)).toBe(true);
    expect(canAccessMerchantResource(superAdmin, 'admin.audit.read', null)).toBe(true);
  });

  it('权限不足时抛 KTT_1002', () => {
    expect(() => assertCan(staff, 'admin.merchant.write', merchantId)).toThrow(KttError);
    try {
      assertCan(staff, 'admin.merchant.write', merchantId);
    } catch (error) {
      expect((error as KttError).code).toBe('KTT_1002');
      expect((error as KttError).httpStatus).toBe(403);
    }
  });
});
