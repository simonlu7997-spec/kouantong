/**
 * 线索写入的会话归属校验（P2-15）：
 * 数据库外键只保证会话存在，不保证属于当前访客。
 */
import { describe, expect, it } from 'vitest';
import { LeadService } from '../src/application/lead-service.ts';

const VISITOR = 'visitor-a';
const OTHER = 'visitor-b';

function makeService(conversation: { visitorId: string } | null) {
  const created: Array<Record<string, unknown>> = [];
  const service = new LeadService({
    leads: {
      async create(input: Record<string, unknown>) {
        created.push(input);
        return { id: 'lead-1', ...input } as never;
      },
      async listByMerchant() {
        return { items: [], nextCursor: null } as never;
      },
    } as never,
    merchants: {
      async findById(id: string) {
        return {
          id,
          status: 'active',
          latitude: 44.2,
          longitude: 80.4,
        } as never;
      },
      async list() {
        return { items: [], nextCursor: null } as never;
      },
      async listTranslations() {
        return [] as never;
      },
    },
    conversations: {
      async findById() {
        return conversation;
      },
    },
    clock: { now: () => new Date('2026-11-10T00:00:00.000Z') },
    ids: { next: () => 'lead-1' },
  });
  return { service, created };
}

const base = {
  visitorId: VISITOR,
  merchantId: 'merchant-1',
  leadType: 'phone' as const,
  sourceChannel: 'h5' as const,
  metadata: { phone: '13800000000' },
};

describe('LeadService conversationId 归属', () => {
  it('会话属于本人时正常写入', async () => {
    const { service, created } = makeService({ visitorId: VISITOR });
    await service.record({ ...base, conversationId: 'conv-1' });
    expect(created).toHaveLength(1);
    expect(created[0]?.conversationId).toBe('conv-1');
  });

  it('会话属于他人时拒绝（不能把线索挂到别人会话上）', async () => {
    const { service, created } = makeService({ visitorId: OTHER });
    await expect(service.record({ ...base, conversationId: 'conv-1' })).rejects.toMatchObject({
      code: 'KTT_1003',
    });
    expect(created).toHaveLength(0);
  });

  it('会话不存在时拒绝', async () => {
    const { service, created } = makeService(null);
    await expect(service.record({ ...base, conversationId: 'missing' })).rejects.toMatchObject({
      code: 'KTT_1003',
    });
    expect(created).toHaveLength(0);
  });

  it('不传 conversationId 时不触发归属校验', async () => {
    const { service, created } = makeService(null);
    await service.record(base);
    expect(created).toHaveLength(1);
  });
});
