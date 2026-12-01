import { describe, expect, it } from 'vitest';
import { AnonymousSessionService, AlipaySessionService, type AlipayAuthPort } from '../src/application/anonymous-session.ts';
import { PreferencesService } from '../src/application/preferences.ts';
import {
  FixedClock,
  InMemoryIdentityRepository,
  InMemoryProfileRepository,
  InMemoryVisitorRepository,
} from './fakes.ts';

const NOW = new Date('2026-10-08T04:00:00.000Z');
const PEPPER = 'dev-only-pepper-please-rotate';

function setup() {
  const clock = new FixedClock(NOW);
  const visitors = new InMemoryVisitorRepository();
  const identities = new InMemoryIdentityRepository();
  const profiles = new InMemoryProfileRepository();
  const ids = { next: () => 'generated-id' };
  const anonymousSessions = new AnonymousSessionService({ visitors, identities, clock, ids, pepper: PEPPER });
  const preferences = new PreferencesService({ visitors, profiles, clock });
  return { clock, visitors, identities, profiles, anonymousSessions, preferences };
}

describe('匿名会话（ARCH_SPEC §7.3）', () => {
  it('首次进入创建访客并写入不可逆 Cookie 锚点', async () => {
    const ctx = setup();
    const result = await ctx.anonymousSessions.open({ locale: 'ru-RU' });
    expect(result.created).toBe(true);
    expect(result.profileConsentRequired).toBe(true);
    const anchors = await ctx.identities.listByVisitor(result.visitorId);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.identityType).toBe('visitor_cookie');
    expect(anchors[0]?.identityHash).toMatch(/^[0-9a-f]{64}$/);
    expect(anchors[0]?.identityHash).not.toContain(result.visitorId);
  });

  it('携带有效 Cookie 时返回原会话（天然幂等）', async () => {
    const ctx = setup();
    const first = await ctx.anonymousSessions.open({ locale: 'zh-CN' });
    ctx.clock.advanceMs(60_000);
    const second = await ctx.anonymousSessions.open({ locale: 'zh-CN', existingVisitorId: first.visitorId });
    expect(second.created).toBe(false);
    expect(second.visitorId).toBe(first.visitorId);
    expect(second.profileConsentRequired).toBe(true);
  });

  it('Cookie 失效（访客不存在）时创建新会话，不报错', async () => {
    const ctx = setup();
    const result = await ctx.anonymousSessions.open({
      locale: 'kk-KZ',
      existingVisitorId: '33333333-3333-4333-8333-333333333333',
    });
    expect(result.created).toBe(true);
  });

  it('支付宝授权码幂等：同一 userId 复用访客', async () => {
    const ctx = setup();
    const alipay: AlipayAuthPort = {
      async exchangeAuthCode() {
        return { alipayUserId: '2088000000000000' };
      },
    };
    const service = new AlipaySessionService({
      alipay,
      visitors: ctx.visitors,
      identities: ctx.identities,
      clock: ctx.clock,
      fieldEncryptionKey: 'dev-only-field-key-32-bytes-long!',
      pepper: PEPPER,
    });
    const first = await service.open({ authCode: 'code-1', locale: 'zh-CN' });
    const second = await service.open({ authCode: 'code-2', locale: 'zh-CN' });
    expect(second.visitorId).toBe(first.visitorId);
    expect(second.created).toBe(false);
  });

  it('支付宝返回空标识时抛 KTT_2501', async () => {
    const ctx = setup();
    const service = new AlipaySessionService({
      alipay: { async exchangeAuthCode() {
        return { alipayUserId: '' };
      } },
      visitors: ctx.visitors,
      identities: ctx.identities,
      clock: ctx.clock,
      fieldEncryptionKey: 'dev-only-field-key-32-bytes-long!',
      pepper: PEPPER,
    });
    await expect(service.open({ authCode: 'x', locale: 'zh-CN' })).rejects.toMatchObject({ code: 'KTT_2501' });
  });
});

describe('画像与同意（PATCH /me/preferences）', () => {
  it('授予同意时写入时间戳，撤回时写撤回时间戳', async () => {
    const ctx = setup();
    const session = await ctx.anonymousSessions.open({ locale: 'zh-CN' });
    const granted = await ctx.preferences.update({
      visitorId: session.visitorId,
      profileConsent: true,
      routeText: '霍尔果斯 -> 阿拉木图',
      priceBand: 'mid',
    });
    expect(granted.profileConsent).toBe(true);
    expect(granted.priceBand).toBe('mid');

    const revoked = await ctx.preferences.update({ visitorId: session.visitorId, profileConsent: false });
    expect(revoked.profileConsent).toBe(false);
    const row = ctx.visitors.rows.get(session.visitorId);
    expect(row?.consentRevokedAt).not.toBeNull();
    expect(row?.profileConsentAt).not.toBeNull();
  });

  it('访客不存在时抛 KTT_1001', async () => {
    const ctx = setup();
    await expect(
      ctx.preferences.update({ visitorId: '44444444-4444-4444-8444-444444444444', profileConsent: true }),
    ).rejects.toMatchObject({ code: 'KTT_1001' });
  });
});
