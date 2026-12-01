/**
 * @ktt/domain-identity / domain / visitor-cookie —— 匿名访客 Cookie（kt_vid）签名（ARCH_SPEC §7.3 / 审查 P1-4）
 *
 * Cookie 值格式：`v1.<visitorId>.<base64url(HMAC-SHA256(secret, "v1." + visitorId))>`。
 * 身份延续只接受服务端可验证的签名 Cookie；裸 UUID 或签名不合法一律判为「无会话」，
 * 由服务端重新签发新身份，绝不沿用请求体或非法 Cookie 中的 visitorId。
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Cookie 版本前缀，便于未来无缝轮换格式/密钥。 */
export const VISITOR_COOKIE_VERSION = 'v1';

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function computeSignature(version: string, visitorId: string, secret: string): string {
  return createHmac('sha256', secret).update(version + '.' + visitorId).digest('base64url');
}

/** 生成带签名的 kt_vid 值；密钥缺失时拒绝签发（绝不产生无签名 Cookie）。 */
export function signVisitorCookie(visitorId: string, secret: string): string {
  if (!secret) throw new Error('访客 Cookie 签名密钥缺失，拒绝签发');
  return VISITOR_COOKIE_VERSION + '.' + visitorId + '.' + computeSignature(VISITOR_COOKIE_VERSION, visitorId, secret);
}

/**
 * 校验 kt_vid：仅接受 `v1.<uuid>.<sig>` 且 HMAC 匹配时返回 visitorId；
 * 缺失签名的裸 UUID、版本不符、UUID 形状非法或签名不匹配一律返回 null。
 */
export function verifyVisitorCookie(value: string, secret: string): string | null {
  if (!secret || value.length === 0) return null;
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  const version = parts[0] as string;
  const visitorId = parts[1] as string;
  const signature = parts[2] as string;
  if (version !== VISITOR_COOKIE_VERSION || !UUID_PATTERN.test(visitorId) || signature.length === 0) return null;
  const expected = computeSignature(version, visitorId, secret);
  const actualBuffer = Buffer.from(signature, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) return null;
  return visitorId;
}
