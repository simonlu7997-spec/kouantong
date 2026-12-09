/**
 * @ktt/adapters / alipay / notification —— 异步通知解析与 RSA2 验签（ARCH_SPEC §7.6）
 *
 * 支持两种支付宝通知形态：
 *  1) 表单/JSON 通知：sign + sign_type 在报文体内，按 canonicalizeParams 验签；
 *  2) 头部签名通知：alipay-signature / alipay-sign-type 头，对原始报文体验签。
 * 验签失败必须抛错，绝不返回“信任”。
 */
import type { VerifiedPaymentNotification } from '@ktt/domain-payment';
import { AlipayProviderError } from './errors.ts';
import { canonicalizeParams, verifyContent, yuanToFen, type AlipaySignType } from './rsa2.ts';

export interface NotificationVerifyConfig {
  publicKey: string;
  appId?: string | null;
  sellerId?: string | null;
  /** 强制标记通知类型（退款通知走单独路由）。 */
  forceType?: 'payment' | 'refund';
}

export function parseNotificationBody(rawBody: Buffer, contentType?: string): Record<string, string> {
  const text = rawBody.toString('utf8');
  const type = (contentType ?? '').toLowerCase();
  if (type.includes('json') || text.trimStart().startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const result: Record<string, string> = {};
      for (const key of Object.keys(parsed)) {
        const value = parsed[key];
        if (value === null || value === undefined) continue;
        result[key] = typeof value === 'string' ? value : JSON.stringify(value);
      }
      return result;
    } catch (error) {
      throw new AlipayProviderError('ALIPAY_SIGNATURE_INVALID', '通知报文不是合法 JSON', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const params = new URLSearchParams(text);
  const result: Record<string, string> = {};
  for (const [key, value] of params.entries()) result[key] = value;
  return result;
}

function headerOf(headers: Record<string, string>, name: string): string | undefined {
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  const upper = name.toUpperCase();
  for (const key of Object.keys(headers)) {
    if (key.toUpperCase() === upper) return headers[key];
  }
  return undefined;
}

export function verifyNotification(
  rawBody: Buffer,
  headers: Record<string, string>,
  config: NotificationVerifyConfig,
): VerifiedPaymentNotification {
  const contentType = headerOf(headers, 'content-type');
  const params = parseNotificationBody(rawBody, contentType);
  const headerSignature = headerOf(headers, 'alipay-signature') ?? headerOf(headers, 'alipay_sign');
  const headerSignType = (headerOf(headers, 'alipay-sign-type') ?? headerOf(headers, 'sign_type') ?? 'RSA2') as AlipaySignType;

  let signType: AlipaySignType;
  let verified: boolean;
  if (headerSignature) {
    signType = headerSignType === 'RSA' ? 'RSA' : 'RSA2';
    verified = verifyContent(rawBody.toString('utf8'), headerSignature, config.publicKey, signType);
  } else {
    const sign = params.sign;
    const declared = (params.sign_type ?? 'RSA2').toUpperCase();
    signType = declared === 'RSA' ? 'RSA' : 'RSA2';
    if (!sign) {
      throw new AlipayProviderError('ALIPAY_SIGNATURE_INVALID', '通知缺少签名');
    }
    verified = verifyContent(canonicalizeParams(params, { excludeSignType: true }), sign, config.publicKey, signType);
  }
  if (!verified) {
    throw new AlipayProviderError('ALIPAY_SIGNATURE_INVALID', '支付宝通知验签失败');
  }

  const notifyType: 'payment' | 'refund' =
    config.forceType ?? (params.refund_status || params.out_refund_no || params.notify_type === 'refund' ? 'refund' : 'payment');

  const appId = params.app_id ?? null;
  const sellerId = params.seller_id ?? null;
  const outTradeNo = params.out_trade_no ?? null;

  // P1-12：关键必填字段缺失一律拒绝（不得默认放行）。
  const missing: string[] = [];
  if (!outTradeNo) missing.push('out_trade_no');
  if (!appId) missing.push('app_id');
  if (!sellerId) missing.push('seller_id');
  if (!params.notify_id && !params.notifyId) missing.push('notify_id');
  if (notifyType === 'payment') {
    if (!params.trade_no) missing.push('trade_no');
    if (!params.total_amount) missing.push('total_amount');
    if (!params.trade_status) missing.push('trade_status');
  }
  if (missing.length > 0) {
    throw new AlipayProviderError('ALIPAY_NOTIFICATION_INVALID', '通知缺少必填字段', { missing });
  }

  // 配置了应用/商户时必须出现且相等（缺失已在上方拒绝）。
  if (config.appId && appId !== config.appId) {
    throw new AlipayProviderError('ALIPAY_MERCHANT_MISMATCH', '通知 app_id 与应用配置不一致', { appId });
  }
  if (config.sellerId && sellerId !== config.sellerId) {
    throw new AlipayProviderError('ALIPAY_MERCHANT_MISMATCH', '通知 seller_id 与商户配置不一致', { sellerId });
  }

  // P1-12：显式解析币种，非 CNY 一律拒绝（缺省视为 CNY）。
  const currency = (params.currency ?? 'CNY').toUpperCase();
  if (currency !== 'CNY') {
    throw new AlipayProviderError('ALIPAY_CURRENCY_MISMATCH', '通知币种非预期', { currency });
  }

  const totalAmountFen = params.total_amount ? yuanToFen(params.total_amount) : 0;
  const refundAmountFen = params.refund_fee ? yuanToFen(params.refund_fee) : null;

  const resolvedOutTradeNo = outTradeNo as string;
  return {
    notifyId: params.notify_id ?? params.notifyId ?? resolvedOutTradeNo + ':' + (params.trade_status ?? params.refund_status ?? 'na'),
    notifyType,
    outTradeNo: resolvedOutTradeNo,
    providerTradeNo: params.trade_no ?? null,
    tradeStatus: params.trade_status ?? '',
    outRefundNo: params.out_refund_no ?? params.out_request_no ?? null,
    refundStatus: params.refund_status ?? null,
    refundAmountFen,
    totalAmountFen,
    sellerId,
    appId,
    signType,
    rawParams: params,
  };
}
