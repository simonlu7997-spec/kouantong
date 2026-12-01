/**
 * @ktt/api / bootstrap/identity —— 身份用例装配（ARCH_SPEC §4.3 规则 4/5）
 */
import { KttError } from '@ktt/contracts';
import type { Env } from '@ktt/config';
import {
  AlipaySessionService,
  AnonymousSessionService,
  PreferencesService,
  StaffAuthService,
  hashIdentity,
  newId,
  sha256Hex,
  signAccessToken,
  systemClock,
  type StaffAuthConfig,
} from '@ktt/domain-identity';
import { createAlipayAuthProvider } from '@ktt/adapters';
import { createRepositories, type Repositories } from '@ktt/db';

export interface IdentityUseCases {
  anonymousSessions: AnonymousSessionService;
  alipaySessions: AlipaySessionService;
  preferences: PreferencesService;
  staffAuth: StaffAuthService;
  visitorTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  accessTokenSecret: string;
  /** 匿名访客 Cookie（kt_vid）HMAC 签名密钥（审查 P1-4）。 */
  visitorCookieSecret: string;
  issueVisitorToken(visitorId: string): string;
  hashIp(ip: string): string;
}

export function resolveSecret(env: Env, value: string | undefined, key: string): string {
  if (value && value.length > 0) return value;
  if (env.KTT_ENV === 'production') {
    throw new KttError('KTT_9000', key + ' 未配置：生产环境必须显式提供');
  }
  return 'dev-only-' + key + '-placeholder-0000000000';
}

export function buildIdentityUseCases(input: { env: Env; repositories: Repositories }): IdentityUseCases {
  const { env, repositories } = input;
  const pepper = resolveSecret(env, env.PHONE_HASH_PEPPER, 'PHONE_HASH_PEPPER');
  const fieldEncryptionKey = resolveSecret(env, env.FIELD_ENCRYPTION_KEY, 'FIELD_ENCRYPTION_KEY');
  const accessTokenSecret = resolveSecret(env, env.ACCESS_TOKEN_SECRET, 'ACCESS_TOKEN_SECRET');
  const visitorCookieSecret = resolveSecret(env, env.VISITOR_COOKIE_SECRET, 'VISITOR_COOKIE_SECRET');

  const ids = { next: () => newId() };
  const authConfig: StaffAuthConfig = {
    accessTokenTtlSeconds: env.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlSeconds: env.REFRESH_TOKEN_TTL_SECONDS,
    loginMaxFailures: env.LOGIN_MAX_FAILURES,
    loginLockMinutes: env.LOGIN_LOCK_MINUTES,
    accessTokenSecret,
    fieldEncryptionKey,
  };

  // Task 21：/sessions/alipay 的 AuthPort 由 adapters 的 stub/real Provider 提供（ALIPAY_PROVIDER 切换）。
  const alipayAuth = createAlipayAuthProvider({
    mode: env.ALIPAY_PROVIDER,
    gatewayUrl: env.ALIPAY_GATEWAY_URL,
    appId: env.ALIPAY_APP_ID ?? null,
    privateKey: env.ALIPAY_PRIVATE_KEY ?? null,
  });

  return {
    anonymousSessions: new AnonymousSessionService({
      visitors: repositories.visitors,
      identities: repositories.identities,
      clock: systemClock,
      ids,
      pepper,
    }),
    alipaySessions: new AlipaySessionService({
      alipay: alipayAuth.provider,
      visitors: repositories.visitors,
      identities: repositories.identities,
      clock: systemClock,
      fieldEncryptionKey,
      pepper,
    }),
    preferences: new PreferencesService({
      visitors: repositories.visitors,
      profiles: repositories.profiles,
      clock: systemClock,
      // 审查 P1-5：撤回同意必须写入不可变审计日志。
      audit: repositories.auditLogs,
    }),
    staffAuth: new StaffAuthService({
      staffUsers: repositories.staffUsers,
      refreshTokens: repositories.refreshTokens,
      auditLogs: repositories.auditLogs,
      clock: systemClock,
      config: authConfig,
    }),
    visitorTokenTtlSeconds: 3600,
    refreshTokenTtlSeconds: env.REFRESH_TOKEN_TTL_SECONDS,
    accessTokenSecret,
    visitorCookieSecret,
    issueVisitorToken(visitorId: string): string {
      return signAccessToken(
        { sub: visitorId, role: 'visitor', merchantId: null, sid: 'visitor' },
        accessTokenSecret,
        3600,
        systemClock.now(),
      );
    },
    hashIp(ip: string): string {
      return sha256Hex(ip + pepper);
    },
  };
}

export function buildRepositories(context: { db: unknown }): Repositories {
  return createRepositories(context.db as never);
}

export const identityHelpers = { hashIdentity, sha256Hex };
