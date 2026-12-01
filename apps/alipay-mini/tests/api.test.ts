import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient, newIdempotencyKey } from '../miniprogram/services/api';
import { fail, ok, TEST_BASE_URL, createRouter } from './helpers';

describe('api client（/api/v1 信封 + 访客 Bearer）', () => {
  it('解包 data 并拼接 /api/v1 前缀', async () => {
    const { host, requests } = createRouter(() => ok({ visitorId: 'v-1' }));
    const api = createApiClient({ host, baseUrl: TEST_BASE_URL });
    const data = await api.post<{ visitorId: string }>('/sessions/alipay', { authCode: 'x', locale: 'zh-CN' });
    expect(data).toEqual({ visitorId: 'v-1' });
    expect(requests[0]?.path).toBe('/api/v1/sessions/alipay');
    expect(requests[0]?.method).toBe('POST');
  });

  it('携带 getAccessToken 时注入 Authorization: Bearer', async () => {
    const { host, requests } = createRouter(() => ok({ ok: true }));
    const api = createApiClient({ host, baseUrl: TEST_BASE_URL, getAccessToken: () => 'token-abc' });
    await api.get('/me/orders', { type: 'hotel' });
    expect(requests[0]?.headers.authorization).toBe('Bearer token-abc');
    expect(requests[0]?.query.get('type')).toBe('hotel');
  });

  it('幂等写接口注入 Idempotency-Key（长度 16–128）', async () => {
    const { host, requests } = createRouter(() => ok({ order: {} }));
    const api = createApiClient({ host, baseUrl: TEST_BASE_URL });
    await api.post('/hotel-orders', { roomTypeId: 'r' }, { idempotencyKey: newIdempotencyKey() });
    const key = requests[0]?.headers['Idempotency-Key'] ?? '';
    expect(key.length).toBeGreaterThanOrEqual(16);
    expect(key.length).toBeLessThanOrEqual(128);
  });

  it('错误信封映射为 ApiError（保留 code / status）', async () => {
    const { host } = createRouter(() => fail(409, 'KTT_2001', '房态不足'));
    const api = createApiClient({ host, baseUrl: TEST_BASE_URL });
    await expect(api.post('/hotel-orders', {})).rejects.toMatchObject({
      name: 'ApiError',
      code: 'KTT_2001',
      status: 409,
    });
  });

  it('网络异常映射为 ApiError(status=0, code=NETWORK)', async () => {
    const { host } = createRouter(() => {
      throw new Error('boom');
    });
    const api = createApiClient({ host, baseUrl: TEST_BASE_URL });
    const error = await api.get('/me/orders', { type: 'hotel' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isNetworkError).toBe(true);
    expect((error as ApiError).status).toBe(0);
  });
});
