/**
 * @ktt/alipay-mini / services / auth —— 支付宝授权登录（ARCH_SPEC §7.3 POST /sessions/alipay）
 *
 * 流程：my.getAuthCode('auth_base') → POST /sessions/alipay {authCode, locale} → 存会话（visitorId + accessToken）。
 * 幂等：服务端以支付宝 userId Upsert；重复登录返回同一访客。
 */
import type { Locale } from '@ktt/i18n';
import { AUTH_SCOPE } from '../config';
import type { ApiClient } from './api';
import { ApiError } from './api';
import type { MiniHost } from './host';
import type { SessionStore, VisitorSession } from './storage';

export interface AlipaySessionData {
  visitorId: string;
  accessToken: string;
  expiresIn: number;
}

export class AuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

export interface AuthServiceDeps {
  host: MiniHost;
  api: ApiClient;
  store: SessionStore;
  now?: () => Date;
}

export class AuthService {
  private readonly deps: AuthServiceDeps;
  private readonly now: () => Date;

  constructor(deps: AuthServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
  }

  current(): VisitorSession | null {
    return this.deps.store.getValid();
  }

  /** 授权登录：换 authCode → 服务端换会话 → 落盘。 */
  async login(locale: Locale): Promise<VisitorSession> {
    let authCode: string;
    try {
      authCode = await this.deps.host.getAuthCode(AUTH_SCOPE);
    } catch (error) {
      throw new AuthError('AUTH_CODE_FAILED', error instanceof Error ? error.message : '授权码获取失败');
    }
    if (!authCode) {
      throw new AuthError('AUTH_CODE_FAILED', '未获得支付宝授权码');
    }
    try {
      const data = await this.deps.api.post<AlipaySessionData>('/sessions/alipay', { authCode, locale });
      const session: VisitorSession = {
        visitorId: data.visitorId,
        accessToken: data.accessToken,
        expiresAt: new Date(this.now().getTime() + data.expiresIn * 1000).toISOString(),
        locale,
      };
      this.deps.store.set(session);
      this.deps.store.setLocale(locale);
      return session;
    } catch (error) {
      if (error instanceof ApiError) {
        throw new AuthError(error.code, error.message);
      }
      throw new AuthError('KTT_9000', error instanceof Error ? error.message : '登录失败');
    }
  }

  /** 复用有效会话；否则重新授权登录。 */
  async ensure(locale: Locale): Promise<VisitorSession> {
    const existing = this.deps.store.getValid();
    if (existing) {
      if (existing.locale !== locale) {
        const updated: VisitorSession = { ...existing, locale };
        this.deps.store.set(updated);
        this.deps.store.setLocale(locale);
        return updated;
      }
      return existing;
    }
    return this.login(locale);
  }

  logout(): void {
    this.deps.store.clear();
  }
}
