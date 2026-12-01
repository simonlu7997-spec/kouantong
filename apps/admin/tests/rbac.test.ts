import { describe, expect, it } from 'vitest';
import {
  canAccessMerchantResource,
  hasPermission,
  navForActor,
  navForRole,
  permissionsForRole,
} from '../src/lib/rbac.ts';

describe('管理端 RBAC 矩阵（§1.3 / §10.7）', () => {
  it('merchant_staff 越权访问 admin.merchant.read 被拒绝', () => {
    expect(hasPermission('merchant_staff', 'admin.merchant.read')).toBe(false);
    expect(hasPermission('merchant_staff', 'admin.merchant.write')).toBe(false);
  });

  it('merchant_staff 越权访问 merchant.profile.write 被拒绝（仅 merchant_admin 可写）', () => {
    expect(hasPermission('merchant_staff', 'merchant.profile.write')).toBe(false);
    expect(hasPermission('merchant_admin', 'merchant.profile.write')).toBe(true);
  });

  it('merchant_staff 越权访问 merchant.inventory.write 被拒绝', () => {
    expect(hasPermission('merchant_staff', 'merchant.inventory.write')).toBe(false);
    expect(hasPermission('merchant_admin', 'merchant.inventory.write')).toBe(true);
  });

  it('operator 越权访问 admin.audit.read 被拒绝（仅 super_admin 可读审计）', () => {
    expect(hasPermission('operator', 'admin.audit.read')).toBe(false);
    expect(hasPermission('super_admin', 'admin.audit.read')).toBe(true);
  });

  it('operator 具备运营跨商家权限，但不具备商家写权限', () => {
    expect(hasPermission('operator', 'admin.merchant.write')).toBe(true);
    expect(hasPermission('operator', 'admin.dispatch.assign')).toBe(true);
    expect(hasPermission('operator', 'merchant.inventory.write')).toBe(false);
  });

  it('商家员工只能访问本商家资源：跨商家被拒绝', () => {
    expect(canAccessMerchantResource('merchant_admin', 'merchant-a', 'merchant.profile.read', 'merchant-b')).toBe(false);
    expect(canAccessMerchantResource('merchant_admin', 'merchant-a', 'merchant.profile.read', 'merchant-a')).toBe(true);
    expect(canAccessMerchantResource('merchant_admin', 'merchant-a', 'merchant.profile.read', null)).toBe(false);
  });

  it('运营/超管可跨商家访问任意商家资源', () => {
    expect(canAccessMerchantResource('operator', null, 'admin.merchant.read', 'merchant-b')).toBe(true);
    expect(canAccessMerchantResource('super_admin', null, 'admin.merchant.read', 'merchant-b')).toBe(true);
  });

  it('导航按角色裁剪：商家角色不含运营菜单，运营角色不含商家菜单', () => {
    const staffNav = navForRole('merchant_staff').map((item) => item.key);
    expect(staffNav).not.toContain('merchants');
    expect(staffNav).not.toContain('products');
    expect(staffNav).not.toContain('conversations');
    expect(staffNav).not.toContain('audit');
    const operatorNav = navForRole('operator').map((item) => item.key);
    expect(operatorNav).not.toContain('audit');
    expect(operatorNav).not.toContain('merchant-inventory');
    expect(navForRole('super_admin').map((item) => item.key)).toContain('audit');
  });

  it('导航按商家类别裁剪：房态维护只对住宿类可见（A 项）', () => {
    const hotel = navForActor('merchant_admin', 'hotel').map((item) => item.key);
    expect(hotel).toContain('merchant-inventory');

    for (const category of ['restaurant', 'leisure', 'shopping_fulfiller']) {
      const keys = navForActor('merchant_admin', category).map((item) => item.key);
      expect(keys, category + ' 类商家不应看到房态维护').not.toContain('merchant-inventory');
      // 其他商户菜单不受影响。
      expect(keys).toContain('merchant-profile');
      expect(keys).toContain('merchant-orders');
    }
  });

  it('类别未知时不做类别裁剪（保持旧行为，避免网络抖动清空菜单）', () => {
    expect(navForActor('merchant_admin', null).map((item) => item.key)).toContain('merchant-inventory');
    expect(navForActor('merchant_admin', undefined).map((item) => item.key)).toContain('merchant-inventory');
  });

  it('权限矩阵与 §7.4 角色定义一致（merchant_admin 覆盖全部商家写权限）', () => {
    expect(permissionsForRole('merchant_admin')).toContain('merchant.offering.write');
    expect(permissionsForRole('merchant_admin')).toContain('merchant.order.respond');
    expect(permissionsForRole('super_admin').length).toBeGreaterThan(permissionsForRole('operator').length);
  });
});
