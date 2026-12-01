/**
 * @ktt/domain-identity / application / anonymous-session —— 匿名访客会话（ARCH_SPEC §7.3）
 * 天然幂等：已有有效 kt_vid 时返回原会话。
 */
import { KttError } from '@ktt/contracts';
import { hashIdentity } from '../domain/crypto.ts';
import { hasActiveProfileConsent } from '../domain/consent.ts';
import type {
  ClockPort,
  IdGeneratorPort,
  IdentityRepositoryPort,
  Locale,
  VisitorRepositoryPort,
} from '../ports/index.ts';

export interface AnonymousSessionDeps {
  visitors: VisitorRepositoryPort;
  identities: IdentityRepositoryPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  /** PHONE_HASH_PEPPER：同时用于访客 Cookie 锚点的不可逆哈希。 */
  pepper: string;
}

export interface AnonymousSessionResult {
  visitorId: string;
  locale: Locale;
  profileConsentRequired: boolean;
  created: boolean;
}

export const KT_VISITOR_COOKIE = 'kt_vid';

export class AnonymousSessionService {
  readonly deps: AnonymousSessionDeps;

  constructor(deps: AnonymousSessionDeps) {
    this.deps = deps;
  }

  async open(input: { locale: Locale; existingVisitorId?: string | null }): Promise<AnonymousSessionResult> {
    const now = this.deps.clock.now();
    if (input.existingVisitorId) {
      const existing = await this.deps.visitors.findById(input.existingVisitorId);
      if (existing) {
        await this.deps.visitors.touch(existing.id, now);
        if (existing.preferredLocale !== input.locale) {
          await this.deps.visitors.updateLocale(existing.id, input.locale, now);
        }
        await this.ensureCookieAnchor(existing.id);
        return {
          visitorId: existing.id,
          locale: input.locale,
          profileConsentRequired: !hasActiveProfileConsent(existing),
          created: false,
        };
      }
    }
    const visitor = await this.deps.visitors.create({ locale: input.locale, at: now });
    await this.ensureCookieAnchor(visitor.id);
    return {
      visitorId: visitor.id,
      locale: visitor.preferredLocale,
      profileConsentRequired: true,
      created: true,
    };
  }

  /** 匿名 Cookie 锚点：只存不可逆哈希，不存原始 Cookie。 */
  private async ensureCookieAnchor(visitorId: string): Promise<void> {
    await this.deps.identities.upsert({
      visitorId,
      identityType: 'visitor_cookie',
      identityHash: hashIdentity(visitorId, this.deps.pepper),
      ciphertext: null,
      verifiedAt: null,
    });
  }

  /** 供中间件校验 kt_vid 是否对应当前访客。 */
  async resolveCookieHash(visitorId: string): Promise<string> {
    return hashIdentity(visitorId, this.deps.pepper);
  }
}

/** 支付宝授权码换取会话（外部调用由 adapters 的 AlipayAuthPort 提供）。 */
export interface AlipayAuthPort {
  exchangeAuthCode(authCode: string): Promise<{ alipayUserId: string; phone?: string | null }>;
}

export interface AlipaySessionDeps {
  alipay: AlipayAuthPort;
  visitors: VisitorRepositoryPort;
  identities: IdentityRepositoryPort;
  clock: ClockPort;
  fieldEncryptionKey: string;
  pepper: string;
}

export interface AlipaySessionResult {
  visitorId: string;
  locale: Locale;
  created: boolean;
}

/** 以支付宝 userId Upsert，幂等（ARCH_SPEC §7.3）。 */
export class AlipaySessionService {
  readonly deps: AlipaySessionDeps;

  constructor(deps: AlipaySessionDeps) {
    this.deps = deps;
  }

  async open(input: { authCode: string; locale: Locale }): Promise<AlipaySessionResult> {
    let identity: { alipayUserId: string; phone?: string | null };
    try {
      identity = await this.deps.alipay.exchangeAuthCode(input.authCode);
    } catch (error) {
      // §7.2 边界：外部授权失败一律映射为 KTT_2501（502），不向客户端暴露供应商细节。
      if (error instanceof KttError) throw error;
      throw new KttError('KTT_2501', '支付宝授权失败', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    if (!identity.alipayUserId) {
      throw new KttError('KTT_2501', '支付宝授权失败：未返回用户标识');
    }
    const now = this.deps.clock.now();
    const hash = hashIdentity(identity.alipayUserId, this.deps.pepper);
    const existing = await this.deps.identities.findByHash('alipay_user_id', hash);
    if (existing) {
      await this.deps.visitors.touch(existing.visitorId, now);
      return { visitorId: existing.visitorId, locale: input.locale, created: false };
    }
    const visitor = await this.deps.visitors.create({ locale: input.locale, at: now });
    await this.deps.identities.upsert({
      visitorId: visitor.id,
      identityType: 'alipay_user_id',
      identityHash: hash,
      ciphertext: null,
      verifiedAt: now,
    });
    return { visitorId: visitor.id, locale: input.locale, created: true };
  }
}
