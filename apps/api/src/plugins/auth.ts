/**
 * @ktt/api / plugins/auth —— 访客 Cookie 与管理端 Bearer 解析（ARCH_SPEC §7.1）
 * 匿名身份由 Secure Cookie kt_vid 维持；管理端使用 Bearer Access Token。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { KttError, type Locale } from '@ktt/contracts';
import { verifyAccessToken, verifyVisitorCookie, type ActorContext, type StaffRole } from '@ktt/domain-identity';

export const VISITOR_COOKIE = 'kt_vid';
export const REFRESH_COOKIE = 'kt_refresh';
/** 小程序访客 Access Token 的 role（ARCH_SPEC §7.3 POST /sessions/alipay 返回 accessToken）。 */
export const VISITOR_ROLE = 'visitor';
const STAFF_ROLES: ReadonlySet<StaffRole> = new Set<StaffRole>([
  'merchant_staff',
  'merchant_admin',
  'operator',
  'super_admin',
]);

declare module 'fastify' {
  interface FastifyRequest {
    visitorId: string | null;
    actor: ActorContext | null;
  }
}

export interface AuthDeps {
  accessTokenSecret: string;
  /** 匿名访客 Cookie（kt_vid）HMAC 签名密钥；用于校验签名，缺失签名的裸 UUID 视为无会话。 */
  visitorCookieSecret: string;
  cookieSecure: boolean;
  /** 前台在线心跳（详情页 frontdeskLive）；缺省时不记录，便于测试/精简装配。 */
  staffUsers?: { touchLastSeen(id: string, at: Date): Promise<void> };
}

/**
 * 解析 Cookie 的 Secure 语义（审查 P1-11）：上游已 HTTPS 终止时附加 Secure。
 *
 * - `request.protocol` 只在请求来自受信代理 hop 时才采信 `X-Forwarded-Proto`
 *   （见 bootstrap/server 的 trustProxy 配置），因此直连客户端伪造的 XFP 无效。
 * - `forceSecure` 来自部署基址 `API_PUBLIC_BASE_URL`：公网 https 部署应显式设为 https。
 * - 本机明文 HTTP（开发/测试）保持不追加 Secure，避免本地会话不可用。
 */
export function cookieSecureFor(request: FastifyRequest, forceSecure: boolean): boolean {
  return forceSecure || request.protocol === 'https';
}

export function registerAuthContext(app: FastifyInstance, deps: AuthDeps): void {
  app.decorateRequest('visitorId', null);
  app.decorateRequest('actor', null);

  app.addHook('onRequest', async (request) => {
    request.visitorId = readVisitorId(request, deps.visitorCookieSecret);
    const token = readBearerToken(request);
    if (!token) return;
    const claims = verifyAccessToken(token, deps.accessTokenSecret, new Date());
    if (!claims) return;
    // 小程序访客令牌（role='visitor'，见 /sessions/alipay）：仅确立访客身份，绝不升级为管理端 actor。
    if (claims.role === VISITOR_ROLE) {
      if (!request.visitorId && isUuid(claims.sub)) request.visitorId = claims.sub;
      return;
    }
    // 非员工角色的 Bearer 一律忽略（防止伪造 role 越权进入管理端路由）。
    if (!STAFF_ROLES.has(claims.role as StaffRole)) return;
    request.actor = {
      staffUserId: claims.sub,
      role: claims.role as StaffRole,
      merchantId: claims.merchantId,
    };
    // 前台在线心跳：写入失败不影响请求（详情页 frontdeskLive 依赖它）。
    void deps.staffUsers?.touchLastSeen(claims.sub, new Date()).catch(() => {});
  });
}

export function parseCookies(request: FastifyRequest): Record<string, string> {
  const header = request.headers.cookie;
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) result[name] = decodeURIComponent(value);
  }
  return result;
}

function isUuid(value: string): boolean {
  return /^[0-9a-fA-F-]{36}$/.test(value);
}

/**
 * 读取访客身份：仅接受服务端 HMAC 签名的 kt_vid（`v1.<uuid>.<sig>`）。
 * 裸 UUID、篡改签名或缺失签名一律判为「无会话」（审查 P1-4），由服务端重新签发新身份。
 */
function readVisitorId(request: FastifyRequest, secret: string): string | null {
  const value = parseCookies(request)[VISITOR_COOKIE];
  if (!value) return null;
  return verifyVisitorCookie(value, secret);
}

function readBearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export function setCookie(
  reply: FastifyReply,
  name: string,
  value: string,
  options: { secure: boolean; maxAgeSeconds: number; httpOnly?: boolean; path?: string },
): void {
  const parts = [
    name + '=' + encodeURIComponent(value),
    'Path=' + (options.path ?? '/'),
    'Max-Age=' + String(options.maxAgeSeconds),
    'SameSite=Lax',
  ];
  if (options.httpOnly !== false) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  reply.header('set-cookie', parts.join('; '));
}

export function clearCookie(reply: FastifyReply, name: string, secure: boolean): void {
  const parts = [name + '=', 'Path=/', 'Max-Age=0', 'SameSite=Lax', 'HttpOnly'];
  if (secure) parts.push('Secure');
  reply.header('set-cookie', parts.join('; '));
}

/**
 * 访客身份：优先 Cookie kt_vid，其次小程序 Bearer 访问令牌（role='visitor'，由 /sessions/alipay 下发）。
 */
export function requireVisitor(request: FastifyRequest): string {
  if (!request.visitorId) throw new KttError('KTT_1001', '未认证或会话已过期');
  return request.visitorId;
}

export function requireStaff(request: FastifyRequest): ActorContext {
  if (!request.actor) throw new KttError('KTT_1001', '未认证或会话已过期');
  return request.actor;
}

export type { Locale };
