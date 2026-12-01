/**
 * @ktt/domain-ride / domain / ride —— 出行信息撮合的确定性规则（ARCH_SPEC v1.0.20）。
 *
 * 边界：不派单、不排序分配、不报价、不设计价规则、不经手车费。
 * 本文件只做纯函数判断，不触碰 IO 与存储。
 */

/** 叫车单有效期：12 分钟（v1.0.20 冻结；可用环境变量覆盖，但默认值即契约）。 */
export const RIDE_REQUEST_TTL_MS = 12 * 60 * 1000;
/** 接单后临时位置共享有效期：30 分钟。 */
export const RIDE_POSITION_TTL_MS = 30 * 60 * 1000;
/** 单次叫车最大人数上限（车型与合规约束）。 */
export const MAX_PASSENGER_COUNT = 6;

export type RideStatus = 'open' | 'contacted' | 'closed' | 'cancelled' | 'expired';
export type RideQualification = 'pending' | 'verified' | 'revoked';
export type RideVehicleStatus = 'active' | 'disabled';
export type RideSubscriptionStatus = 'trial' | 'active' | 'inactive';
export type RideComplaintStatus = 'open' | 'handling' | 'resolved' | 'rejected';
export type RideReporterType = 'visitor' | 'vehicle';
export type RideContactAction = 'viewed' | 'called' | 'closed';

/** 终态：位置必须清空、共享必须停止。 */
export function isTerminalStatus(status: RideStatus): boolean {
  return status === 'closed' || status === 'cancelled' || status === 'expired';
}

export function computeExpiresAt(now: Date, ttlMs: number = RIDE_REQUEST_TTL_MS): Date {
  return new Date(now.getTime() + ttlMs);
}

export function computePositionExpiresAt(now: Date, ttlMs: number = RIDE_POSITION_TTL_MS): Date {
  return new Date(now.getTime() + ttlMs);
}

/** 单是否仍在有效期内且非终态。 */
export function isRequestActive(status: RideStatus, expiresAt: Date, now: Date): boolean {
  if (isTerminalStatus(status)) return false;
  return expiresAt.getTime() > now.getTime();
}

/** 资质门禁：只有「已验证 + 启用」的车辆才看得到单。 */
export function canVehicleSeeRequests(vehicle: {
  qualificationStatus: RideQualification;
  status: RideVehicleStatus;
}): boolean {
  return vehicle.qualificationStatus === 'verified' && vehicle.status === 'active';
}

/** 状态流转校验：仅允许规约中列出的边。 */
export function canTransition(from: RideStatus, to: RideStatus): boolean {
  switch (from) {
    case 'open':
      return to === 'contacted' || to === 'cancelled' || to === 'expired' || to === 'closed';
    case 'contacted':
      return to === 'closed' || to === 'expired' || to === 'cancelled';
    default:
      return false;
  }
}

/** 人数与必填文本校验（供路由与领域复用，避免各自实现）。 */
export function validateNewRequest(input: {
  originText: string;
  destinationText: string;
  passengerCount?: number;
}): { ok: true } | { ok: false; reason: 'origin_required' | 'destination_required' | 'passenger_count_invalid' } {
  if (input.originText.trim().length === 0) return { ok: false, reason: 'origin_required' };
  if (input.destinationText.trim().length === 0) return { ok: false, reason: 'destination_required' };
  const count = input.passengerCount ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > MAX_PASSENGER_COUNT) {
    return { ok: false, reason: 'passenger_count_invalid' };
  }
  return { ok: true };
}
