/**
 * @ktt/domain-identity / application / preferences —— 画像与同意（ARCH_SPEC §2.4 / §7.3 PATCH /me/preferences）
 *
 * 同意语义（审查 P1-5）：
 *  - 撤回同意后**停止画像增强**：不再写入任何新的画像字段；
 *  - 对既有画像**执行去标识化**（清空路线/车型/价格带/偏好，保留画像行以维持身份延续）；
 *  - 每次撤回写入不可变审计日志；
 *  - 撤回操作幂等（已是撤回态时仅记录审计，不重复写画像）。
 * 仅在同意生效（profileConsentAt 晚于 consentRevokedAt）时才写入画像，未撤回时行为不变。
 */
import { KttError } from '@ktt/contracts';
import { hasActiveProfileConsent } from '../domain/consent.ts';
import { sha256Hex } from '../domain/crypto.ts';
import type {
  AuditLogWrite,
  AuditRepositoryPort,
  ClockPort,
  Locale,
  ProfileRepositoryPort,
  VisitorRepositoryPort,
} from '../ports/index.ts';

export interface PreferencesDeps {
  visitors: VisitorRepositoryPort;
  profiles: ProfileRepositoryPort;
  clock: ClockPort;
  /** 审计出口（撤回同意必留痕）。未注入时跳过审计（单元测试可用）。 */
  audit?: AuditRepositoryPort;
}

export interface PreferencesInput {
  visitorId: string;
  locale?: Locale;
  routeText?: string;
  vehicleType?: string;
  priceBand?: 'budget' | 'mid' | 'premium';
  profileConsent: boolean;
  /** 请求级审计上下文（可选，HTTP 层注入）。 */
  requestId?: string;
  ipHash?: string;
}

export interface PreferencesResult {
  visitorId: string;
  locale: Locale;
  routeText: string | null;
  vehicleType: string | null;
  priceBand: 'budget' | 'mid' | 'premium' | null;
  profileConsent: boolean;
}

export class PreferencesService {
  readonly deps: PreferencesDeps;

  constructor(deps: PreferencesDeps) {
    this.deps = deps;
  }

  async update(input: PreferencesInput): Promise<PreferencesResult> {
    const now = this.deps.clock.now();
    const visitor = await this.deps.visitors.findById(input.visitorId);
    if (!visitor) throw new KttError('KTT_1001', '会话不存在或已过期');

    if (input.locale && input.locale !== visitor.preferredLocale) {
      await this.deps.visitors.updateLocale(visitor.id, input.locale, now);
    }

    const wasActive = hasActiveProfileConsent(visitor);
    const consented = await this.deps.visitors.setProfileConsent(visitor.id, input.profileConsent, now);
    const active = hasActiveProfileConsent(consented);

    if (active) {
      // 同意生效：写入画像（未撤回时行为与既有实现一致）。
      const profile = await this.deps.profiles.upsert({
        visitorId: visitor.id,
        routeText: input.routeText,
        vehicleType: input.vehicleType,
        priceBand: input.priceBand,
        at: now,
      });
      return {
        visitorId: visitor.id,
        locale: consented.preferredLocale,
        routeText: profile.routeText,
        vehicleType: profile.vehicleType,
        priceBand: profile.priceBand,
        profileConsent: true,
      };
    }

    // 撤回同意：停止写入，去标识化既有画像，并记录审计。
    const before = await this.deps.profiles.get(visitor.id);
    const deidentified = before ? await this.deps.profiles.deidentify({ visitorId: visitor.id, at: now }) : null;
    await this.appendRevokeAudit({
      visitorId: visitor.id,
      requestId: input.requestId ?? null,
      ipHash: input.ipHash ?? null,
      wasActive,
      before,
      after: deidentified,
    });

    return {
      visitorId: visitor.id,
      locale: consented.preferredLocale,
      routeText: deidentified ? deidentified.routeText : null,
      vehicleType: deidentified ? deidentified.vehicleType : null,
      priceBand: deidentified ? deidentified.priceBand : null,
      profileConsent: false,
    };
  }

  private async appendRevokeAudit(input: {
    visitorId: string;
    requestId: string | null;
    ipHash: string | null;
    wasActive: boolean;
    before: { routeText: string | null; vehicleType: string | null; priceBand: string | null } | null;
    after: { routeText: string | null; vehicleType: string | null; priceBand: string | null } | null;
  }): Promise<void> {
    if (!this.deps.audit) return;
    const entry: AuditLogWrite = {
      actorType: 'visitor',
      actorId: input.visitorId,
      action: 'profile.consent.revoked',
      resourceType: 'user_profile',
      resourceId: input.visitorId,
      requestId: input.requestId,
      ipHash: input.ipHash,
      // P1-6：审计保留三年，绝不写入自由文本路线原文。
      // 只记录"是否存在"与不可逆摘要，便于事后核对而不泄露地址/手机号。
      beforeData: input.before
        ? {
            routeTextPresent: Boolean(input.before.routeText),
            routeTextDigest: input.before.routeText ? sha256Hex(input.before.routeText) : null,
            vehicleType: input.before.vehicleType,
            priceBand: input.before.priceBand,
          }
        : null,
      afterData: { deidentified: input.after !== null, transitioned: input.wasActive },
    };
    await this.deps.audit.append(entry);
  }
}
