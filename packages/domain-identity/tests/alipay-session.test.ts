import { describe, expect, it } from 'vitest';
import { KttError } from '@ktt/contracts';
import { AlipaySessionService, type AlipayAuthPort } from '../src/index.ts';

interface FakeVisitor {
  id: string;
  preferredLocale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  profileConsentAt: Date | null;
  consentRevokedAt: Date | null;
  lastSeenAt: Date;
  createdAt: Date;
}

function build(alipay: AlipayAuthPort) {
  const visitors = new Map<string, FakeVisitor>();
  const identities: Array<{ visitorId: string; identityType: string; identityHash: string }> = [];
  let seq = 0;
  const repository = {
    async create(input: { locale: 'zh-CN' | 'ru-RU' | 'kk-KZ'; at?: Date }) {
      seq += 1;
      const visitor: FakeVisitor = {
        id: '00000000-0000-4000-8000-' + String(seq).padStart(12, '0'),
        preferredLocale: input.locale,
        profileConsentAt: null,
        consentRevokedAt: null,
        lastSeenAt: input.at ?? new Date(),
        createdAt: input.at ?? new Date(),
      };
      visitors.set(visitor.id, visitor);
      return visitor;
    },
    async findById(id: string) {
      return visitors.get(id) ?? null;
    },
    async touch() {},
    async updateLocale() {},
    async setProfileConsent() {
      throw new Error('not used');
    },
  };
  const identityRepository = {
    async upsert(input: { visitorId: string; identityType: string; identityHash: string; ciphertext: Buffer | null; verifiedAt: Date | null }) {
      identities.push({ visitorId: input.visitorId, identityType: input.identityType, identityHash: input.identityHash });
      return { id: 'i', ...input, createdAt: new Date() } as never;
    },
    async findByHash(identityType: string, identityHash: string) {
      const found = identities.find((row) => row.identityType === identityType && row.identityHash === identityHash);
      if (!found) return null;
      return { id: 'i', visitorId: found.visitorId, identityType, identityHash, verifiedAt: new Date(), createdAt: new Date() } as never;
    },
    async listByVisitor() {
      return [];
    },
  };
  const service = new AlipaySessionService({
    alipay,
    visitors: repository as never,
    identities: identityRepository as never,
    clock: { now: () => new Date() },
    fieldEncryptionKey: 'dev-only-key-0000000000',
    pepper: 'pepper-0000000000',
  });
  return { service, identities };
}

const okPort: AlipayAuthPort = {
  exchangeAuthCode: async (code: string) => ({ alipayUserId: '2088-' + code, phone: null }),
};

describe('AlipaySessionService（§7.3 POST /sessions/alipay）', () => {
  it('首次授权创建访客并写入 alipay_user_id 锚点', async () => {
    const { service, identities } = build(okPort);
    const result = await service.open({ authCode: 'code-1', locale: 'zh-CN' });
    expect(result.created).toBe(true);
    expect(identities[0]?.identityType).toBe('alipay_user_id');
  });

  it('同一支付宝用户重复授权返回同一访客（幂等）', async () => {
    const { service } = build(okPort);
    const first = await service.open({ authCode: 'code-1', locale: 'zh-CN' });
    const second = await service.open({ authCode: 'code-1', locale: 'ru-RU' });
    expect(second.visitorId).toBe(first.visitorId);
    expect(second.created).toBe(false);
  });

  it('授权失败映射为 KTT_2501（不向客户端暴露供应商细节）', async () => {
    const failing: AlipayAuthPort = {
      exchangeAuthCode: async () => {
        throw new Error('network down');
      },
    };
    const { service } = build(failing);
    const error = await service.open({ authCode: 'code-x', locale: 'zh-CN' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KttError);
    expect((error as KttError).code).toBe('KTT_2501');
  });
});
