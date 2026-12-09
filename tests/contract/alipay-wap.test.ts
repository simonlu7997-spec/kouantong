/**
 * 契约测试：支付宝 H5 手机网站支付（tradeType='wap'）
 *
 * 关键约定：
 * - wap 走 alipay.trade.wap.pay，返回可直接跳转的收银台 URL；
 * - 支付前拿不到支付宝交易号 → providerTradeNo 必须是 null（provider_trade_no 有 UNIQUE 约束，不能写空串）；
 * - jsapi（小程序）路径保持原样，不受影响。
 */
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RealAlipayProvider, StubAlipayProvider } from '../../packages/adapters/src/alipay/index.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const NOW = new Date('2026-12-07T09:00:00+08:00');
const baseInput = {
  outTradeNo: 'PAY202612070001',
  subject: '住宿订单 KT001',
  amountFen: 12800,
  returnPath: 'pages/pay-result/index',
  expiresAt: new Date('2026-12-07T09:15:00+08:00'),
};

function realProvider(overrides: Partial<ConstructorParameters<typeof RealAlipayProvider>[0]> = {}) {
  return new RealAlipayProvider({
    gatewayUrl: 'https://openapi.alipay.com/gateway.do',
    appId: '2021000000000000',
    sellerId: '2088612984196693',
    privateKey,
    publicKey,
    notifyUrl: 'https://www.bianxiaoer.net/webhooks/alipay/payment',
    returnUrlBase: 'https://www.bianxiaoer.net',
    now: () => NOW,
    ...overrides,
  });
}

describe('H5 手机网站支付（real）', () => {
  it('生成收银台 URL，含 wap.pay 方法、QUICK_WAP_WAY、return_url 与签名', async () => {
    const trade = await realProvider().createTrade({ ...baseInput, tradeType: 'wap' });
    expect(trade.providerTradeNo).toBeNull();
    const url = new URL(trade.clientParams.payUrl!);
    expect(url.origin + url.pathname).toBe('https://openapi.alipay.com/gateway.do');
    expect(url.searchParams.get('method')).toBe('alipay.trade.wap.pay');
    expect(url.searchParams.get('app_id')).toBe('2021000000000000');
    expect(url.searchParams.get('sign_type')).toBe('RSA2');
    expect(url.searchParams.get('sign')).toBeTruthy();
    expect(url.searchParams.get('return_url')).toBe('https://www.bianxiaoer.net/pages/pay-result/index');
    expect(url.searchParams.get('notify_url')).toBe('https://www.bianxiaoer.net/webhooks/alipay/payment');
    const biz = JSON.parse(url.searchParams.get('biz_content')!);
    expect(biz.out_trade_no).toBe('PAY202612070001');
    expect(biz.total_amount).toBe('128.00');
    expect(biz.product_code).toBe('QUICK_WAP_WAY');
  });

  it('未配置 returnUrlBase 时不拼接 return_url（不伪造回跳地址）', async () => {
    const trade = await realProvider({ returnUrlBase: null }).createTrade({ ...baseInput, tradeType: 'wap' });
    const url = new URL(trade.clientParams.payUrl!);
    expect(url.searchParams.get('return_url')).toBeNull();
  });
});

describe('H5 手机网站支付（stub）', () => {
  it('stub 返回假收银台地址且 providerTradeNo 为 null', async () => {
    const stub = new StubAlipayProvider();
    const trade = await stub.createTrade({ ...baseInput, tradeType: 'wap' });
    expect(trade.providerTradeNo).toBeNull();
    expect(trade.clientParams.payUrl).toContain('method=alipay.trade.wap.pay');
    expect(trade.clientParams.payUrl).toContain(encodeURIComponent(baseInput.outTradeNo));
  });

  it('默认 jsapi 路径不受影响，仍返回真实风格交易号', async () => {
    const stub = new StubAlipayProvider();
    const trade = await stub.createTrade({ ...baseInput });
    expect(typeof trade.providerTradeNo).toBe('string');
    expect(trade.providerTradeNo).toMatch(/^STUB/);
  });
});
