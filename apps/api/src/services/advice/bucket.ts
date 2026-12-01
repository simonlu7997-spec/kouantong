/**
 * @ktt/api / services / advice / bucket —— 灰度分桶（稳定、可复现、不含 PII 明文）。
 *
 * 用 visitorId + 目标类型做 SHA-256，取前 4 字节对 1000 取模：
 * 同一访客在同一类目标上的桶位固定，不会一刷新就换组。
 */
import { createHash } from 'node:crypto';

export type AdviceTargetTypeLike = 'hotel' | 'merchant' | 'product';

export function adviceBucket(visitorId: string, targetType: AdviceTargetTypeLike): number {
  const digest = createHash('sha256').update(visitorId + ':' + targetType).digest();
  return digest.readUInt32BE(0) % 1000;
}

/** 是否命中灰度：rolloutPermille 为 0–1000。 */
export function inAdviceRollout(
  visitorId: string,
  targetType: AdviceTargetTypeLike,
  rolloutPermille: number,
): boolean {
  if (rolloutPermille <= 0) return false;
  if (rolloutPermille >= 1000) return true;
  return adviceBucket(visitorId, targetType) < rolloutPermille;
}
