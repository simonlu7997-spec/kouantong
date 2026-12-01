/**
 * @ktt/domain-identity —— 匿名访客、支付宝身份、员工账号、RBAC、同意与画像合并（ARCH_SPEC §4.1 #5）
 */
export const moduleName = '@ktt/domain-identity' as const;
export const moduleDescription =
  '匿名访客、支付宝身份、员工账号、RBAC、同意与画像合并（ARCH_SPEC §4.1 #5）' as const;
export type ModuleName = typeof moduleName;

export * from './domain/crypto.ts';
export * from './domain/visitor-cookie.ts';
export * from './domain/consent.ts';
export * from './ports/index.ts';
export * from './application/rbac.ts';
export * from './application/anonymous-session.ts';
export * from './application/preferences.ts';
export * from './application/staff-auth.ts';
