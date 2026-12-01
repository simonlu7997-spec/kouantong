/**
 * @ktt/domain-identity / domain / consent —— 画像同意状态判定（ARCH_SPEC §2.4 / §7.3）
 * 以最后一次同意/撤回事件为准（时间戳相等视为撤回生效）。
 */
export interface ConsentTimestamps {
  profileConsentAt: Date | null;
  consentRevokedAt: Date | null;
}

export function hasActiveProfileConsent(visitor: ConsentTimestamps): boolean {
  if (visitor.profileConsentAt === null) return false;
  if (visitor.consentRevokedAt === null) return true;
  return visitor.profileConsentAt.getTime() > visitor.consentRevokedAt.getTime();
}
