/**
 * 契约测试：埋点批量上报 Schema 与注册表一致性（ARCH_SPEC §7.3 POST /events/batch / Task 23）。
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { endpointById, publicApi } from '../../packages/contracts/src/index.ts';

const { analyticsBatchInputSchema, analyticsBatchDataSchema } = publicApi;

function sample(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventId: randomUUID(),
    sessionId: randomUUID(),
    eventName: 'conversation_started',
    occurredAt: '2026-10-09T10:00:00.000Z',
    ...overrides,
  };
}

describe('analyticsBatchInputSchema', () => {
  it('接受合法批量（含可选 locale/merchantId/businessOrderId/properties）', () => {
    const parsed = analyticsBatchInputSchema.safeParse({
      events: [
        sample(),
        sample({
          locale: 'ru-RU',
          merchantId: randomUUID(),
          businessOrderId: randomUUID(),
          properties: { intent: 'find_hotel' },
        }),
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('拒绝空批与超过 50 条', () => {
    expect(analyticsBatchInputSchema.safeParse({ events: [] }).success).toBe(false);
    expect(
      analyticsBatchInputSchema.safeParse({ events: Array.from({ length: 51 }, () => sample()) }).success,
    ).toBe(false);
  });

  it('拒绝非法 eventId / sessionId / occurredAt / locale', () => {
    expect(analyticsBatchInputSchema.safeParse({ events: [sample({ eventId: 'nope' })] }).success).toBe(false);
    expect(analyticsBatchInputSchema.safeParse({ events: [sample({ sessionId: 'nope' })] }).success).toBe(false);
    expect(analyticsBatchInputSchema.safeParse({ events: [sample({ occurredAt: 'yesterday' })] }).success).toBe(false);
    expect(analyticsBatchInputSchema.safeParse({ events: [sample({ locale: 'en-US' })] }).success).toBe(false);
  });

  it('返回体 {accepted,duplicates,rejected} 契约', () => {
    expect(analyticsBatchDataSchema.safeParse({ accepted: 1, duplicates: 0, rejected: 2 }).success).toBe(true);
    expect(analyticsBatchDataSchema.safeParse({ accepted: -1, duplicates: 0, rejected: 0 }).success).toBe(false);
  });

  it('注册表登记 POST /events/batch（访客鉴权、错误码 1000/1100）', () => {
    const endpoint = endpointById('postEventsBatch');
    expect(endpoint.method).toBe('POST');
    expect(endpoint.path).toBe('/events/batch');
    expect(endpoint.auth).toBe('visitor');
    expect(endpoint.errorCodes).toEqual(['KTT_1000', 'KTT_1100']);
  });
});
