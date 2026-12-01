/**
 * @ktt/api / routes/auth —— 身份、匿名会话、员工认证（ARCH_SPEC §7.3 / §7.4）
 * 传输层只做解析与映射；业务规则位于 @ktt/domain-identity。
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { KttError, localeSchema } from '@ktt/contracts';
import { signVisitorCookie } from '@ktt/domain-identity';
import type { IdentityUseCases } from '../bootstrap/identity.ts';
import type { MemoryUseCases } from '../bootstrap/memory.ts';
import { envelope } from '../plugins/errors.ts';
import {
  REFRESH_COOKIE,
  VISITOR_COOKIE,
  clearCookie,
  cookieSecureFor,
  parseCookies,
  requireVisitor,
  setCookie,
} from '../plugins/auth.ts';

/**
 * §7.3 入参仅 `{locale, channel:'h5'}`；身份延续只通过服务端可验证的 kt_vid Cookie，
 * 请求体不接受也不读取 existingVisitorId（审查 P1-4）。
 */
const anonymousBody = z.object({
  locale: localeSchema,
  channel: z.literal('h5'),
});

const alipayBody = z.object({ authCode: z.string().min(1).max(512), locale: localeSchema });

const preferencesBody = z.object({
  locale: localeSchema.optional(),
  routeText: z.string().max(500).optional(),
  vehicleType: z.string().max(100).optional(),
  priceBand: z.enum(['budget', 'mid', 'premium']).optional(),
  profileConsent: z.boolean(),
});

const loginBody = z.object({
  username: z.string().min(3).max(64),
  password: z.string().min(8).max(256),
  totpCode: z.string().regex(/^\d{6}$/).optional(),
});

export interface AuthRouteDeps {
  identity: IdentityUseCases;
  cookieSecure: boolean;
  /** 匿名访客 Cookie（kt_vid）HMAC 签名密钥（审查 P1-4）。 */
  visitorCookieSecret: string;
  /** 记忆清理用例（撤回同意时清空画像事实/删除摘要并写审计；任务 29）。 */
  memory?: MemoryUseCases;
}

export async function registerAuthRoutes(app: FastifyInstance, deps: AuthRouteDeps): Promise<void> {
  // 访客 Cookie 生命周期 365 天；Secure 语义按请求解析（HTTPS 终止才追加，见 cookieSecureFor）。
  const visitorCookieMaxAgeSeconds = 60 * 60 * 24 * 365;

  app.post('/sessions/anonymous', { schema: { body: anonymousBody } }, async (request, reply) => {
    const body = request.body as z.infer<typeof anonymousBody>;
    // 身份延续只接受服务端签名校验通过的 Cookie（request.visitorId 由 plugins/auth 验签得出）。
    const existing = request.visitorId ?? null;
    const result = await deps.identity.anonymousSessions.open({ locale: body.locale, existingVisitorId: existing });
    setCookie(reply, VISITOR_COOKIE, signVisitorCookie(result.visitorId, deps.visitorCookieSecret), {
      secure: cookieSecureFor(request, deps.cookieSecure),
      maxAgeSeconds: visitorCookieMaxAgeSeconds,
    });
    return reply.send(
      envelope(request, {
        visitorId: result.visitorId,
        locale: result.locale,
        profileConsentRequired: result.profileConsentRequired,
      }),
    );
  });

  app.post('/sessions/alipay', { schema: { body: alipayBody } }, async (request, reply) => {
    const body = request.body as z.infer<typeof alipayBody>;
    const result = await deps.identity.alipaySessions.open({ authCode: body.authCode, locale: body.locale });
    setCookie(reply, VISITOR_COOKIE, signVisitorCookie(result.visitorId, deps.visitorCookieSecret), {
      secure: cookieSecureFor(request, deps.cookieSecure),
      maxAgeSeconds: visitorCookieMaxAgeSeconds,
    });
    return reply.send(
      envelope(request, {
        visitorId: result.visitorId,
        accessToken: deps.identity.issueVisitorToken(result.visitorId),
        expiresIn: deps.identity.visitorTokenTtlSeconds,
      }),
    );
  });

  app.patch('/me/preferences', { schema: { body: preferencesBody } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const body = request.body as z.infer<typeof preferencesBody>;
    const result = await deps.identity.preferences.update({
      visitorId,
      ...body,
      // 撤回同意审计上下文（审查 P1-5）：请求 ID 与不可逆 IP 哈希。
      requestId: request.requestId,
      ipHash: deps.identity.hashIp(request.ip),
    });
    // 撤回同意（ARCH_SPEC §4 第 1044 行 / §6 第 1053 行）：同意门控已先行使检索零命中，
    // 随后清空画像事实值、删除长期摘要并写审计（任务 29 Memory Gate 2）。
    if (!result.profileConsent && deps.memory) {
      await deps.memory.service.revokeCleanup({
        visitorId,
        requestId: request.requestId,
        ipHash: deps.identity.hashIp(request.ip),
      });
    }
    return reply.send(
      envelope(request, {
        visitorId: result.visitorId,
        preferences: {
          locale: result.locale,
          routeText: result.routeText,
          vehicleType: result.vehicleType,
          priceBand: result.priceBand,
          profileConsent: result.profileConsent,
        },
      }),
    );
  });

  app.post('/staff/auth/login', { schema: { body: loginBody } }, async (request, reply) => {
    const body = request.body as z.infer<typeof loginBody>;
    const result = await deps.identity.staffAuth.login({
      ...body,
      requestId: request.requestId,
      ipHash: deps.identity.hashIp(request.ip),
    });
    setCookie(reply, REFRESH_COOKIE, result.refreshToken, {
      secure: cookieSecureFor(request, deps.cookieSecure),
      maxAgeSeconds: deps.identity.refreshTokenTtlSeconds,
    });
    return reply.send(
      envelope(request, {
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
        user: result.user,
      }),
    );
  });

  // 刷新只认证 HttpOnly Refresh Cookie（ARCH_SPEC §7.4）：access token 过期时仍能刷新。
  app.post('/staff/auth/refresh', async (request, reply) => {
    const token = parseCookies(request)[REFRESH_COOKIE];
    if (!token) throw new KttError('KTT_1001', '未认证或会话已过期');
    const result = await deps.identity.staffAuth.refresh({
      refreshToken: token,
      requestId: request.requestId,
      ipHash: deps.identity.hashIp(request.ip),
    });
    setCookie(reply, REFRESH_COOKIE, result.refreshToken, {
      secure: cookieSecureFor(request, deps.cookieSecure),
      maxAgeSeconds: deps.identity.refreshTokenTtlSeconds,
    });
    return reply.send(envelope(request, { accessToken: result.accessToken, expiresIn: result.expiresIn }));
  });

  app.post('/staff/auth/logout', async (request, reply) => {
    const token = parseCookies(request)[REFRESH_COOKIE];
    if (token) await deps.identity.staffAuth.logout({ refreshToken: token });
    clearCookie(reply, REFRESH_COOKIE, cookieSecureFor(request, deps.cookieSecure));
    return reply.send(envelope(request, { loggedOut: true }));
  });

  app.get('/me/session', async (request, reply) => {
    const visitorId = requireVisitor(request);
    return reply.send(envelope(request, { visitorId, actor: request.actor }));
  });
}
