import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AlipayProviderError,
  createAlipayAuthProvider,
  RealAlipayAuthProvider,
  StubAlipayAuthProvider,
  type AlipayHttpTransport,
} from '../src/index';

const TEST_KEY_PAIR = generateKeyPairSync('rsa', { modulusLength: 2048 });
const TEST_PRIVATE_KEY = TEST_KEY_PAIR.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

class CapturingTransport implements AlipayHttpTransport {
  readonly calls: Array<{ url: string; params: Record<string, string> }> = [];
  constructor(private readonly responder: (params: Record<string, string>) => string) {}
  async postForm(url: string, params: Record<string, string>): Promise<string> {
    this.calls.push({ url, params });
    return this.responder(params);
  }
}

describe('支付宝授权 Provider（§7.3 /sessions/alipay 的 AuthPort）', () => {
  it('stub：同一 authCode 恒定映射同一 userId（幂等 Upsert 前提）', async () => {
    const provider = new StubAlipayAuthProvider();
    const first = await provider.exchangeAuthCode('code-abcd');
    const second = await provider.exchangeAuthCode('code-abcd');
    const other = await provider.exchangeAuthCode('code-efgh');
    expect(provider.mode).toBe('stub');
    expect(first.alipayUserId).toMatch(/^2088[0-9a-f]{16}$/);
    expect(second.alipayUserId).toBe(first.alipayUserId);
    expect(other.alipayUserId).not.toBe(first.alipayUserId);
  });

  it('stub：空 authCode / 失败探针抛 ALIPAY_RESPONSE_ERROR', async () => {
    const provider = new StubAlipayAuthProvider();
    await expect(provider.exchangeAuthCode('')).rejects.toBeInstanceOf(AlipayProviderError);
    await expect(provider.exchangeAuthCode('stub-fail:x')).rejects.toBeInstanceOf(AlipayProviderError);
  });

  it('工厂：real 缺 AppID/私钥时显式报错（不静默降级）', () => {
    expect(() =>
      createAlipayAuthProvider({ mode: 'real', gatewayUrl: 'https://gw.test', appId: null, privateKey: null }),
    ).toThrowError(/ALIPAY_APP_ID/);
  });

  it('工厂：stub 模式无需凭证', () => {
    const bundle = createAlipayAuthProvider({ mode: 'stub', gatewayUrl: 'https://gw.test' });
    expect(bundle.mode).toBe('stub');
    expect(bundle.provider).toBeInstanceOf(StubAlipayAuthProvider);
  });

  it('real：按开放平台规则组装 alipay.system.oauth.token 并解析 user_id', async () => {
    const transport = new CapturingTransport(() =>
      JSON.stringify({ alipay_system_oauth_token_response: { code: '10000', user_id: '20881234' } }),
    );
    const provider = new RealAlipayAuthProvider({
      gatewayUrl: 'https://gw.test',
      appId: '2021000000000000',
      privateKey: TEST_PRIVATE_KEY,
      transport,
    });
    const identity = await provider.exchangeAuthCode('real-code');
    expect(identity.alipayUserId).toBe('20881234');
    const params = transport.calls[0]!.params;
    expect(params.method).toBe('alipay.system.oauth.token');
    expect(params.grant_type).toBe('authorization_code');
    expect(params.code).toBe('real-code');
    expect(params.app_id).toBe('2021000000000000');
    expect(params.sign_type).toBe('RSA2');
    expect(typeof params.sign).toBe('string');
  });

  it('real：error_response 映射为 ALIPAY_RESPONSE_ERROR', async () => {
    const transport = new CapturingTransport(() =>
      JSON.stringify({ error_response: { code: '40002', sub_code: 'isv.code-invalid', sub_msg: 'code 无效' } }),
    );
    const provider = new RealAlipayAuthProvider({
      gatewayUrl: 'https://gw.test',
      appId: '2021000000000000',
      privateKey: TEST_PRIVATE_KEY,
      transport,
    });
    await expect(provider.exchangeAuthCode('bad')).rejects.toMatchObject({ code: 'ALIPAY_RESPONSE_ERROR' });
  });
});
