/**
 * 契约测试：支付宝通知 Schema、RSA2 验签与 Provider 边界（ARCH_SPEC Task 11 / §7.6 / §7.8）
 * 使用自签名 RSA 密钥对驱动真实 RSA2 验签，禁止占位实现。
 */
import { generateKeyPairSync } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { endpointById, webhookApi as webhooks } from '../../packages/contracts/src/index.ts';
import {
  AlipayProviderError,
  StubAlipayProvider,
  canonicalizeParams,
  createAlipayProvider,
  fenToYuan,
  signContent,
  stringifyBizContent,
  verifyContent,
  yuanToFen,
} from '../../packages/adapters/src/alipay/index.ts';

const APP_ID = '2021000000000000';
const SELLER_ID = '2088000000000000';

let privateKey = '';
let publicKey = '';

beforeAll(() => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
});

function signedForm(params: Record<string, string>): { body: string; signature: string } {
  const signature = signContent(canonicalizeParams(params), privateKey, 'RSA2');
  const full = { ...params, sign: signature, sign_type: 'RSA2' };
  return { body: new URLSearchParams(full).toString(), signature };
}

function paymentParams(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    notify_id: 'notify-' + Math.random().toString(36).slice(2, 10),
    notify_type: 'trade_status_sync',
    out_trade_no: 'HT202610081200-ABCD1234',
    trade_no: '2026100822001400000000000001',
    trade_status: 'TRADE_SUCCESS',
    total_amount: '328.00',
    app_id: APP_ID,
    seller_id: SELLER_ID,
    charset: 'utf-8',
    ...overrides,
  };
}

function provider(): StubAlipayProvider {
  return new StubAlipayProvider({ appId: APP_ID, sellerId: SELLER_ID, privateKey, publicKey });
}

describe('RSA2 签名工具（node:crypto）', () => {
  it('签名与验签往返一致，篡改即失败', () => {
    const content = canonicalizeParams({ b: '2', a: '1', empty: '' });
    expect(content).toBe('a=1&b=2');
    const signature = signContent(content, privateKey, 'RSA2');
    expect(verifyContent(content, signature, publicKey, 'RSA2')).toBe(true);
    expect(verifyContent(content + 'x', signature, publicKey, 'RSA2')).toBe(false);
  });

  it('API 请求签名：剔除 sign/空值，保留 sign_type，按 ASCII 升序拼接', () => {
    const canonical = canonicalizeParams({ sign: 's', sign_type: 'RSA2', b: '2', a: '1', nil: undefined, blank: '' });
    expect(canonical).toBe('a=1&b=2&sign_type=RSA2');
  });

  it('异步通知验签：sign 与 sign_type 都剔除', () => {
    const canonical = canonicalizeParams(
      { sign: 's', sign_type: 'RSA2', b: '2', a: '1', nil: undefined, blank: '' },
      { excludeSignType: true },
    );
    expect(canonical).toBe('a=1&b=2');
  });

  it('biz_content 序列化把非 ASCII 转成 \\uXXXX（避免 POST 表单验签失败）', () => {
    const json = stringifyBizContent({ out_trade_no: 'A1', refund_reason: '联调测试退款', amount: '0.01' });
    expect(json).toContain('\\u8054');
    expect(/[\u4e00-\u9fff]/.test(json)).toBe(false);
    expect(JSON.parse(json).refund_reason).toBe('联调测试退款');
    expect(JSON.parse(json).amount).toBe('0.01');
  });

  it('元/分换算不丢精度', () => {
    expect(yuanToFen('328.00')).toBe(32800);
    expect(yuanToFen('0.01')).toBe(1);
    expect(yuanToFen('12.3')).toBe(1230);
    expect(fenToYuan(32800)).toBe('328.00');
    expect(fenToYuan(1)).toBe('0.01');
  });
});

describe('支付宝异步通知验签（RSA2）', () => {
  it('验签通过并解析金额、商户、状态', () => {
    const params = paymentParams();
    const { body } = signedForm(params);
    const verified = provider().verifyNotification(Buffer.from(body), {
      'content-type': 'application/x-www-form-urlencoded;charset=utf-8',
    });
    expect(verified.notifyType).toBe('payment');
    expect(verified.outTradeNo).toBe(params.out_trade_no);
    expect(verified.providerTradeNo).toBe(params.trade_no);
    expect(verified.totalAmountFen).toBe(32800);
    expect(verified.sellerId).toBe(SELLER_ID);
    expect(verified.signType).toBe('RSA2');
    expect(verified.rawParams.sign).toBeTruthy();
  });

  it('篡改金额后验签失败（ALIPAY_SIGNATURE_INVALID）', () => {
    const params = paymentParams({ total_amount: '328.00' });
    const { body } = signedForm(params);
    const tampered = body.replace('total_amount=328.00', 'total_amount=1.00');
    expect(() =>
      provider().verifyNotification(Buffer.from(tampered), { 'content-type': 'application/x-www-form-urlencoded' }),
    ).toThrowError(AlipayProviderError);
    try {
      provider().verifyNotification(Buffer.from(tampered), { 'content-type': 'application/x-www-form-urlencoded' });
    } catch (error) {
      expect((error as AlipayProviderError).code).toBe('ALIPAY_SIGNATURE_INVALID');
    }
  });

  it('缺少签名直接拒绝', () => {
    const params = paymentParams();
    expect(() =>
      provider().verifyNotification(Buffer.from(new URLSearchParams(params).toString()), {
        'content-type': 'application/x-www-form-urlencoded',
      }),
    ).toThrowError(/签名/);
  });

  it('seller_id 与配置不一致时拒绝（ALIPAY_MERCHANT_MISMATCH）', () => {
    const params = paymentParams({ seller_id: '2088999999999999' });
    const { body } = signedForm(params);
    try {
      provider().verifyNotification(Buffer.from(body), { 'content-type': 'application/x-www-form-urlencoded' });
      throw new Error('应当拒绝');
    } catch (error) {
      expect((error as AlipayProviderError).code).toBe('ALIPAY_MERCHANT_MISMATCH');
    }
  });

  it('退款通知识别为 refund 并解析退款金额', () => {
    const params = paymentParams({
      refund_status: 'REFUND_SUCCESS',
      out_refund_no: 'RF-HOTEL-1',
      refund_fee: '100.00',
    });
    const { body } = signedForm(params);
    const verified = provider().verifyNotification(Buffer.from(body), {
      'content-type': 'application/x-www-form-urlencoded',
    });
    expect(verified.notifyType).toBe('refund');
    expect(verified.outRefundNo).toBe('RF-HOTEL-1');
    expect(verified.refundAmountFen).toBe(10000);
  });

  it('头部签名（alipay-signature）同样支持', () => {
    const params = paymentParams();
    const raw = JSON.stringify(params);
    const signature = signContent(raw, privateKey, 'RSA2');
    const verified = provider().verifyNotification(Buffer.from(raw), {
      'content-type': 'application/json',
      'alipay-signature': signature,
      'alipay-sign-type': 'RSA2',
    });
    expect(verified.outTradeNo).toBe(params.out_trade_no);
  });
});

describe('Provider 边界（stub / real 可插拔）', () => {
  it('stub 提供确定性 tradeNo 且交易可查询', async () => {
    const stub = provider();
    const trade = await stub.createTrade({
      outTradeNo: 'HT-TEST-1',
      subject: '测试',
      amountFen: 1234,
      returnPath: '/return',
      expiresAt: new Date(Date.now() + 900000),
    });
    expect(trade.providerTradeNo).toMatch(/^STUB[0-9a-f]{24}$/);
    const queried = await stub.queryTrade(trade.providerTradeNo);
    expect(queried.status).toBe('pending');
    expect(queried.amountFen).toBe(1234);
  });

  it('ALIPAY_PROVIDER=real 缺少密钥时显式报错（不伪造已接通）', () => {
    expect(() =>
      createAlipayProvider({ mode: 'real', gatewayUrl: 'https://openapi.alipay.com/gateway.do', appId: APP_ID }),
    ).toThrowError(/ALIPAY_PRIVATE_KEY/);
  });

  it('ALIPAY_PROVIDER=stub 默认可用', () => {
    const bundle = createAlipayProvider({ mode: 'stub', gatewayUrl: 'https://openapi.alipay.com/gateway.do' });
    expect(bundle.mode).toBe('stub');
  });
});

describe('支付宝通知必填项 / 币种 / 原文字节校验（P1-12）', () => {
  function expectCode(params: Record<string, string>, code: string): void {
    const { body } = signedForm(params);
    try {
      provider().verifyNotification(Buffer.from(body), {
        'content-type': 'application/x-www-form-urlencoded;charset=utf-8',
      });
      throw new Error('应当拒绝但通过了');
    } catch (error) {
      expect((error as AlipayProviderError).code).toBe(code);
    }
  }

  it('缺少 seller_id / app_id / trade_no / total_amount 一律拒绝', () => {
    const noSeller: Record<string, string> = paymentParams();
    delete noSeller.seller_id;
    expectCode(noSeller, 'ALIPAY_NOTIFICATION_INVALID');

    const noApp: Record<string, string> = paymentParams();
    delete noApp.app_id;
    expectCode(noApp, 'ALIPAY_NOTIFICATION_INVALID');

    const noTradeNo: Record<string, string> = paymentParams();
    delete noTradeNo.trade_no;
    expectCode(noTradeNo, 'ALIPAY_NOTIFICATION_INVALID');

    const noAmount: Record<string, string> = paymentParams();
    delete noAmount.total_amount;
    expectCode(noAmount, 'ALIPAY_NOTIFICATION_INVALID');
  });

  it('非 CNY 币种拒绝（ALIPAY_CURRENCY_MISMATCH）', () => {
    expectCode(paymentParams({ currency: 'EUR' }), 'ALIPAY_CURRENCY_MISMATCH');
  });

  it('JSON 头部签名按“原始字节”验签（含缩进空白也一致）', () => {
    const params = paymentParams();
    const raw = JSON.stringify(params, null, 2);
    const signature = signContent(raw, privateKey, 'RSA2');
    const verified = provider().verifyNotification(Buffer.from(raw), {
      'content-type': 'application/json',
      'alipay-signature': signature,
      'alipay-sign-type': 'RSA2',
    });
    expect(verified.outTradeNo).toBe(params.out_trade_no);
    expect(verified.totalAmountFen).toBe(32800);
  });

  it('JSON 报文字节被篡改（空白变化）验签失败', () => {
    const params = paymentParams();
    const raw = JSON.stringify(params, null, 2);
    const signature = signContent(raw, privateKey, 'RSA2');
    const tampered = raw.replace('\n', ' \n');
    expect(() =>
      provider().verifyNotification(Buffer.from(tampered), {
        'content-type': 'application/json',
        'alipay-signature': signature,
        'alipay-sign-type': 'RSA2',
      }),
    ).toThrowError(AlipayProviderError);
  });
});

describe('契约注册表（§7.6）', () => {
  it('webhook 端点声明与支付宝约定一致', () => {
    const paymentHook = endpointById('alipayPaymentWebhook');
    expect(paymentHook?.method).toBe('POST');
    expect(paymentHook?.path).toBe('/webhooks/alipay/payment');
    expect(paymentHook?.bodyContentType).toBe('application/x-www-form-urlencoded');
    expect(paymentHook?.errorCodes).toEqual(['KTT_2502', 'KTT_2503']);
    const refundHook = endpointById('alipayRefundWebhook');
    expect(refundHook?.path).toBe('/webhooks/alipay/refund');
  });

  it('通知 Schema 校验与成功响应字面量', () => {
    const parsed = webhooks.alipayNotificationPayloadSchema.safeParse(paymentParams());
    expect(parsed.success).toBe(true);
    expect(webhooks.alipayNotificationResponseSchema.parse('success')).toBe('success');
    const bad = webhooks.alipayNotificationPayloadSchema.safeParse({ out_trade_no: 'x' });
    expect(bad.success).toBe(false);
  });
});
