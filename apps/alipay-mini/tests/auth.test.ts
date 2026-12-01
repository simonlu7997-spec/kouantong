import { describe, expect, it } from 'vitest';
import { createApiClient } from '../miniprogram/services/api';
import { AuthError, AuthService } from '../miniprogram/services/auth';
import { SessionStore } from '../miniprogram/services/storage';
import { createRouter, ok, fail, TEST_BASE_URL, VISITOR_ID } from './helpers';

function build(authCode = 'code-1', expiresIn = 3600) {
  const { host, requests } = createRouter(
    (captured) => {
      if (captured.path === '/api/v1/sessions/alipay') {
        return ok({ visitorId: VISITOR_ID, accessToken: 'at-1', expiresIn });
      }
      return null;
    },
    { authCode },
  );
  const store = new SessionStore({ host });
  const api = createApiClient({ host, baseUrl: TEST_BASE_URL, getAccessToken: () => store.getAccessToken() });
  const auth = new AuthService({ host, api, store });
  return { host, requests, store, auth };
}

describe('支付宝授权登录', () => {
  it('login：getAuthCode → /sessions/alipay → 落盘会话', async () => {
    const { requests, store, auth } = build('code-xyz');
    const session = await auth.login('ru-RU');
    expect(session.visitorId).toBe(VISITOR_ID);
    expect(session.accessToken).toBe('at-1');
    expect(session.locale).toBe('ru-RU');
    expect(store.getValid()?.accessToken).toBe('at-1');
    expect(store.getLocale()).toBe('ru-RU');
    const body = requests[0]?.data as { authCode: string; locale: string };
    expect(body.authCode).toBe('code-xyz');
    expect(body.locale).toBe('ru-RU');
  });

  it('ensure：已有有效会话时复用，不再请求授权码', async () => {
    const { host, requests, auth } = build('code-xyz');
    await auth.login('zh-CN');
    const countAfterLogin = requests.length;
    const session = await auth.ensure('zh-CN');
    expect(session.visitorId).toBe(VISITOR_ID);
    expect(requests.length).toBe(countAfterLogin);
    expect(host).toBeTruthy();
  });

  it('ensure：会话过期时重新登录', async () => {
    const { auth, store } = build('code-2');
    await auth.login('zh-CN');
    const expired = { ...store.get()!, expiresAt: new Date(Date.now() - 1000).toISOString() };
    store.set(expired);
    expect(store.getValid()).toBeNull();
    const session = await auth.ensure('zh-CN');
    expect(session.accessToken).toBe('at-1');
    expect(store.getValid()).not.toBeNull();
  });

  it('授权/登录失败映射为 AuthError（KTT_2501）', async () => {
    const { host } = createRouter(() => fail(502, 'KTT_2501', '支付宝授权失败'));
    const store = new SessionStore({ host });
    const api = createApiClient({ host, baseUrl: TEST_BASE_URL, getAccessToken: () => null });
    const auth = new AuthService({ host, api, store });
    const error = await auth.login('zh-CN').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).code).toBe('KTT_2501');
    expect(store.getValid()).toBeNull();
  });
});
