/**
 * @ktt/adapters / alipay / real-provider —— 支付宝开放平台真实协议实现（ARCH_SPEC §7.8）
 *
 * 说明：本机当前没有支付宝商户号/AppID/分账权限，因此该实现是“协议就绪、待接入”：
 * - 请求组装、RSA2 签名、错误码映射、异步通知验签均按开放平台规则实现；
 * - 所有网络调用经可注入的 AlipayHttpTransport，默认使用全局 fetch；
 * - 未配置 APP_ID/密钥时工厂会显式报错，绝不静默伪造“已接通”。
 */
import type {
  CreateTradeInput,
  PaymentPort,
  RefundInput,
  RefundResult,
  SplitInput,
  SplitResult,
  TradeStatus,
  VerifiedPaymentNotification,
} from '@ktt/domain-payment';
import { AlipayProviderError } from './errors.ts';
import { verifyNotification as verifyNotificationCore } from './notification.ts';
import { canonicalizeParams, fenToYuan, signContent, stringifyBizContent, yuanToFen } from './rsa2.ts';

export interface AlipayHttpTransport {
  /** POST application/x-www-form-urlencoded，返回响应报文原文。 */
  postForm(url: string, params: Record<string, string>): Promise<string>;
}

export interface RealAlipayProviderOptions {
  gatewayUrl: string;
  appId: string;
  sellerId?: string | null;
  privateKey: string;
  publicKey: string;
  notifyUrl?: string | null;
  /** H5 同步回跳的站点根地址（如 https://www.bianxiaoer.net），用于拼接 return_url。 */
  returnUrlBase?: string | null;
  transport?: AlipayHttpTransport;
  now?: () => Date;
}

const SUCCESS_CODE = '10000';

function defaultTransport(): AlipayHttpTransport {
  return {
    async postForm(url, params) {
      const body = new URLSearchParams(params).toString();
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
        body,
      });
      return response.text();
    },
  };
}

function formatTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes()) +
    ':' +
    pad(date.getSeconds())
  );
}

export class RealAlipayProvider implements PaymentPort {
  readonly options: RealAlipayProviderOptions;
  private readonly transport: AlipayHttpTransport;
  private readonly now: () => Date;

  constructor(options: RealAlipayProviderOptions) {
    this.options = options;
    this.transport = options.transport ?? defaultTransport();
    this.now = options.now ?? (() => new Date());
  }

  private buildRequest(method: string, bizContent: Record<string, unknown>, extra: Record<string, string> = {}): Record<string, string> {
    const params: Record<string, string> = {
      app_id: this.options.appId,
      method,
      format: 'JSON',
      charset: 'utf-8',
      sign_type: 'RSA2',
      timestamp: formatTimestamp(this.now()),
      version: '1.0',
      // 非 ASCII（如中文 refund_reason）必须转成 \uXXXX，否则网关验签会失败。
      biz_content: stringifyBizContent(bizContent),
      ...extra,
    };
    const sign = signContent(canonicalizeParams(params), this.options.privateKey, 'RSA2');
    return { ...params, sign };
  }

  private async call(method: string, bizContent: Record<string, unknown>, extra: Record<string, string> = {}): Promise<Record<string, unknown>> {
    let raw: string;
    try {
      raw = await this.transport.postForm(this.options.gatewayUrl, this.buildRequest(method, bizContent, extra));
    } catch (error) {
      throw new AlipayProviderError('ALIPAY_NETWORK_ERROR', '支付宝网关调用失败', {
        method,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch (error) {
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', '支付宝响应不是合法 JSON', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    const responseKey = method.replace(/\./g, '_') + '_response';
    const response = parsed[responseKey];
    if (!response || typeof response !== 'object') {
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', '支付宝响应缺少 ' + responseKey, { raw });
    }
    const node = response as Record<string, unknown>;
    if (node.code !== SUCCESS_CODE) {
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', String(node.sub_msg ?? node.msg ?? '支付宝返回失败'), {
        code: node.code,
        sub_code: node.sub_code,
      });
    }
    return node;
  }

  async createTrade(input: CreateTradeInput): Promise<{ providerTradeNo: string | null; clientParams: Record<string, string>; expiresAt: string }> {
    const timeoutMinutes = Math.max(1, Math.ceil((input.expiresAt.getTime() - this.now().getTime()) / 60000));
    const biz: Record<string, unknown> = {
      out_trade_no: input.outTradeNo,
      total_amount: fenToYuan(input.amountFen),
      subject: input.subject,
      timeout_express: timeoutMinutes + 'm',
    };
    if (input.buyerId) biz.buyer_id = input.buyerId;
    const extra: Record<string, string> = {};
    if (input.notifyUrl ?? this.options.notifyUrl) extra.notify_url = String(input.notifyUrl ?? this.options.notifyUrl);

    // H5 手机网站支付：本地签名后直接拼出收银台 URL，不产生上游交易，
    // 因此支付前拿不到 trade_no（返回 null），由异步通知回填。
    if (input.tradeType === 'wap') {
      const returnUrl = input.returnUrl
        ?? (this.options.returnUrlBase ? this.options.returnUrlBase.replace(/\/$/, '') + '/' + input.returnPath.replace(/^\//, '') : null);
      if (returnUrl) extra.return_url = returnUrl;
      const wapBiz: Record<string, unknown> = {
        out_trade_no: input.outTradeNo,
        total_amount: fenToYuan(input.amountFen),
        subject: input.subject,
        product_code: 'QUICK_WAP_WAY',
        timeout_express: timeoutMinutes + 'm',
      };
      const signed = this.buildRequest('alipay.trade.wap.pay', wapBiz, extra);
      const payUrl = this.options.gatewayUrl + '?' + new URLSearchParams(signed).toString();
      return {
        providerTradeNo: null,
        clientParams: { payUrl, outTradeNo: input.outTradeNo },
        expiresAt: input.expiresAt.toISOString(),
      };
    }

    const response = await this.call('alipay.trade.create', biz, extra);
    const providerTradeNo = String(response.trade_no ?? '');
    return {
      providerTradeNo,
      clientParams: { tradeNo: providerTradeNo, outTradeNo: input.outTradeNo },
      expiresAt: input.expiresAt.toISOString(),
    };
  }

  async queryTrade(providerTradeNo: string): Promise<TradeStatus> {
    const response = await this.call('alipay.trade.query', { trade_no: providerTradeNo });
    const tradeStatus = String(response.trade_status ?? '');
    const status: TradeStatus['status'] =
      tradeStatus === 'TRADE_SUCCESS' || tradeStatus === 'TRADE_FINISHED'
        ? 'succeeded'
        : tradeStatus === 'TRADE_CLOSED'
          ? 'closed'
          : 'pending';
    return {
      outTradeNo: String(response.out_trade_no ?? ''),
      providerTradeNo,
      status,
      amountFen: response.total_amount ? yuanToFen(String(response.total_amount)) : 0,
      buyerId: response.buyer_user_id ? String(response.buyer_user_id) : null,
      sellerId: response.seller_id ? String(response.seller_id) : null,
      rawPayload: response,
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    const biz: Record<string, unknown> = {
      out_trade_no: input.outTradeNo,
      refund_amount: fenToYuan(input.refundAmountFen),
      out_request_no: input.outRequestNo,
    };
    if (input.reason) biz.refund_reason = input.reason;
    const response = await this.call('alipay.trade.refund', biz);
    return {
      outRequestNo: input.outRequestNo,
      providerRefundNo: null,
      status: 'succeeded',
      refundAmountFen: input.refundAmountFen,
      rawPayload: response,
    };
  }

  async createSplit(input: SplitInput): Promise<SplitResult> {
    const biz: Record<string, unknown> = {
      out_request_no: input.outSplitNo,
      trade_no: input.providerTradeNo ?? undefined,
      royalty_parameters: [
        {
          royalty_type: 'transfer',
          trans_in: input.recipientAccountRef,
          amount: fenToYuan(input.amountFen),
          desc: 'kouantong ' + input.recipientType,
        },
      ],
    };
    const response = await this.call('alipay.trade.order.settle', biz);
    return {
      outSplitNo: input.outSplitNo,
      providerSplitNo: response.settle_no ? String(response.settle_no) : input.outSplitNo,
      status: 'succeeded',
      amountFen: input.amountFen,
      rawPayload: response,
    };
  }

  verifyNotification(rawBody: Buffer, headers: Record<string, string>): VerifiedPaymentNotification {
    return verifyNotificationCore(rawBody, headers, {
      publicKey: this.options.publicKey,
      appId: this.options.appId,
      sellerId: this.options.sellerId ?? null,
    });
  }
}
