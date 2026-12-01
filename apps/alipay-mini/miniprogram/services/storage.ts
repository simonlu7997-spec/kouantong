/**
 * @ktt/alipay-mini / services / storage —— 会话与语言偏好持久化
 */
import { normalizeLocale, type Locale } from '@ktt/i18n';
import { DEFAULT_LOCALE, LOCALE_STORAGE_KEY, SESSION_STORAGE_KEY } from '../config';
import type { MiniHost } from './host';

export interface VisitorSession {
  visitorId: string;
  accessToken: string;
  expiresAt: string;
  locale: Locale;
}

function isSession(value: unknown): value is VisitorSession {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.visitorId === 'string' &&
    typeof candidate.accessToken === 'string' &&
    typeof candidate.expiresAt === 'string' &&
    typeof candidate.locale === 'string'
  );
}

export class SessionStore {
  private readonly host: MiniHost;
  private readonly now: () => Date;

  constructor(deps: { host: MiniHost; now?: () => Date }) {
    this.host = deps.host;
    this.now = deps.now ?? (() => new Date());
  }

  get(): VisitorSession | null {
    const raw = this.host.getStorage<unknown>(SESSION_STORAGE_KEY);
    return isSession(raw) ? raw : null;
  }

  set(session: VisitorSession): void {
    this.host.setStorage(SESSION_STORAGE_KEY, session);
  }

  clear(): void {
    this.host.removeStorage(SESSION_STORAGE_KEY);
  }

  isExpired(session: VisitorSession): boolean {
    const expiry = Date.parse(session.expiresAt);
    if (Number.isNaN(expiry)) return true;
    return expiry <= this.now().getTime();
  }

  /** 未过期会话；过期或缺失返回 null。 */
  getValid(): VisitorSession | null {
    const session = this.get();
    if (!session) return null;
    return this.isExpired(session) ? null : session;
  }

  getAccessToken(): string | null {
    return this.getValid()?.accessToken ?? null;
  }

  getLocale(): Locale {
    const raw = this.host.getStorage<unknown>(LOCALE_STORAGE_KEY);
    return typeof raw === 'string' ? normalizeLocale(raw) : DEFAULT_LOCALE;
  }

  setLocale(locale: Locale): void {
    this.host.setStorage(LOCALE_STORAGE_KEY, locale);
  }
}
