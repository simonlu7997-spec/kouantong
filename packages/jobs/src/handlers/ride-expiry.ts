/**
 * @ktt/jobs / handlers / ride-expiry —— 叫车单过期清扫（ARCH_SPEC v1.0.20）。
 *
 * 每轮把 `open`/`contacted` 且已过 12 分钟有效期的单置为 `expired`，
 * **同时清空 origin_lat/origin_lng**（隐私要求：终态不得保留精确位置）。
 * handler 幂等：重复执行只会得到 0 条更新。
 */
import type { ClockPort } from '../ports/index.ts';

export const RIDE_EXPIRY_JOB_TYPE = 'ride.expiry.sweep';

export interface RideExpiryPort {
  /** 置 expired 并清空坐标，返回受影响条数。 */
  expireStale(now: Date): Promise<number>;
}

export interface RideExpiryDeps {
  requests: RideExpiryPort;
  clock: ClockPort;
  /** 每轮过期回调（写日志/指标）。仅有实际过期时才调用。 */
  onSweep?: (expired: number, at: Date) => void;
}

export interface RideExpiryHandler {
  (payload: unknown): Promise<void>;
  /** 测试与离线校验用：直接运行并返回过期条数。 */
  run(): Promise<number>;
}

export function createRideExpiryHandler(deps: RideExpiryDeps): RideExpiryHandler {
  const run = async (): Promise<number> => {
    const now = deps.clock.now();
    const expired = await deps.requests.expireStale(now);
    if (expired > 0) deps.onSweep?.(expired, now);
    return expired;
  };
  const handler = async (): Promise<void> => {
    await run();
  };
  return Object.assign(handler, { run });
}
