/**
 * @ktt/adapters / alipay / stub-provider —— 无商户号时的可插拔本地实现（ARCH_SPEC Task 11 前提）
 *
 * 重要：stub 仅替换“网络交易调用”，回调验签仍走真实 RSA2
 * （notification.verifyNotification），绝不使用 return true 之类的占位实现。
 */
import { createHash } from 'node:crypto';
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
import { canonicalizeParams, signContent } from './rsa2.ts';

export interface StubAlipayProviderOptions {
  appId?: string | null;
  sellerId?: string | null;
  /** 应用私钥（签名出站参数）；离线测试可省略。 */
  privateKey?: string | null;
  /** 支付宝公钥（验签入站通知）；未提供时 verifyNotification 会显式报错。 */
  publicKey?: string | null;
}

interface StubTrade {
  outTradeNo: string;
  providerTradeNo: string;
  amountFen: number;
  status: TradeStatus['status'];
}

export class StubAlipayProvider implements PaymentPort {
  readonly mode = 'stub' as const;
  readonly options: StubAlipayProviderOptions;
  private readonly tradesByProviderNo = new Map<string, StubTrade>();
  private readonly providerNoByOutTradeNo = new Map<string, string>();
  private readonly refunds = new Map<string, RefundResult>();
  private readonly splits = new Map<string, SplitResult>();

  constructor(options: StubAlipayProviderOptions = {}) {
    this.options = options;
  }

  async createTrade(input: CreateTradeInput): Promise<{ providerTradeNo: string | null; clientParams: Record<string, string>; expiresAt: string }> {
    // H5 手机网站支付：stub 只返回一个可识别的假收银台地址，不登记上游交易。
    if (input.tradeType === 'wap') {
      return {
        providerTradeNo: null,
        clientParams: {
          payUrl: 'https://stub.alipay.com/gateway.do?method=alipay.trade.wap.pay&out_trade_no=' + encodeURIComponent(input.outTradeNo),
          outTradeNo: input.outTradeNo,
        },
        expiresAt: input.expiresAt.toISOString(),
      };
    }
    const digest = createHash('sha256').update(input.outTradeNo).digest('hex');
    const providerTradeNo = 'STUB' + digest.slice(0, 24);
    const existing = this.tradesByProviderNo.get(providerTradeNo);
    if (existing) {
      return { providerTradeNo, clientParams: this.clientParams(input, providerTradeNo), expiresAt: input.expiresAt.toISOString() };
    }
    this.tradesByProviderNo.set(providerTradeNo, {
      outTradeNo: input.outTradeNo,
      providerTradeNo,
      amountFen: input.amountFen,
      status: 'pending',
    });
    this.providerNoByOutTradeNo.set(input.outTradeNo, providerTradeNo);
    return { providerTradeNo, clientParams: this.clientParams(input, providerTradeNo), expiresAt: input.expiresAt.toISOString() };
  }

  private clientParams(input: CreateTradeInput, providerTradeNo: string): Record<string, string> {
    const params: Record<string, string> = {
      outTradeNo: input.outTradeNo,
      providerTradeNo,
      amountFen: String(input.amountFen),
      mode: 'stub',
    };
    if (this.options.privateKey) {
      params.sign = signContent(canonicalizeParams(params), this.options.privateKey, 'RSA2');
    }
    return params;
  }

  /** 标记交易为已支付（stub 内部记账，供 queryTrade/对账使用）。 */
  markTradePaid(providerTradeNo: string): void {
    const trade = this.tradesByProviderNo.get(providerTradeNo);
    if (trade) trade.status = 'succeeded';
  }

  private requireTrade(providerTradeNo: string): StubTrade {
    const trade = this.tradesByProviderNo.get(providerTradeNo);
    if (!trade) {
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', 'stub: 交易不存在', { providerTradeNo });
    }
    return trade;
  }

  async queryTrade(providerTradeNo: string): Promise<TradeStatus> {
    const trade = this.requireTrade(providerTradeNo);
    return {
      outTradeNo: trade.outTradeNo,
      providerTradeNo: trade.providerTradeNo,
      status: trade.status,
      amountFen: trade.amountFen,
      buyerId: 'stub-buyer',
      sellerId: this.options.sellerId ?? null,
      rawPayload: { mode: 'stub' },
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    const prior = this.refunds.get(input.outRequestNo);
    if (prior) return prior;
    const providerNo = input.providerTradeNo ?? this.providerNoByOutTradeNo.get(input.outTradeNo) ?? null;
    if (providerNo) {
      const trade = this.requireTrade(providerNo);
      if (input.refundAmountFen > trade.amountFen) {
        const failed: RefundResult = {
          outRequestNo: input.outRequestNo,
          status: 'failed',
          refundAmountFen: input.refundAmountFen,
          failureReason: 'refund_amount_exceeds_trade',
        };
        this.refunds.set(input.outRequestNo, failed);
        return failed;
      }
      if (input.refundAmountFen === trade.amountFen) trade.status = 'refunded';
    }
    const result: RefundResult = {
      outRequestNo: input.outRequestNo,
      providerRefundNo: 'STUBRF' + createHash('sha256').update(input.outRequestNo).digest('hex').slice(0, 20),
      status: 'succeeded',
      refundAmountFen: input.refundAmountFen,
      rawPayload: { mode: 'stub' },
    };
    this.refunds.set(input.outRequestNo, result);
    return result;
  }

  async createSplit(input: SplitInput): Promise<SplitResult> {
    const prior = this.splits.get(input.outSplitNo);
    if (prior) return prior;
    if (!input.recipientAccountRef) {
      const failed: SplitResult = {
        outSplitNo: input.outSplitNo,
        status: 'failed',
        amountFen: input.amountFen,
        failureReason: 'missing_recipient_account',
      };
      this.splits.set(input.outSplitNo, failed);
      return failed;
    }
    const result: SplitResult = {
      outSplitNo: input.outSplitNo,
      providerSplitNo: 'STUBSP' + createHash('sha256').update(input.outSplitNo).digest('hex').slice(0, 20),
      status: 'succeeded',
      amountFen: input.amountFen,
      rawPayload: { mode: 'stub' },
    };
    this.splits.set(input.outSplitNo, result);
    return result;
  }

  verifyNotification(rawBody: Buffer, headers: Record<string, string>): VerifiedPaymentNotification {
    if (!this.options.publicKey) {
      throw new AlipayProviderError('ALIPAY_CONFIG_INVALID', 'stub 验签缺少支付宝公钥（ALIPAY_PUBLIC_KEY）');
    }
    const verified = verifyNotificationCore(rawBody, headers, {
      publicKey: this.options.publicKey,
      appId: this.options.appId ?? null,
      sellerId: this.options.sellerId ?? null,
    });
    // stub 模拟支付宝侧账本：验签通过的成功通知同步更新本地交易状态，保证 queryTrade/对账一致。
    const tradeNo = verified.providerTradeNo ?? this.providerNoByOutTradeNo.get(verified.outTradeNo) ?? null;
    const trade = tradeNo ? this.tradesByProviderNo.get(tradeNo) : undefined;
    if (trade) {
      if (
        verified.notifyType === 'payment' &&
        (verified.tradeStatus === 'TRADE_SUCCESS' || verified.tradeStatus === 'TRADE_FINISHED')
      ) {
        trade.status = 'succeeded';
      }
      if (
        verified.notifyType === 'refund' &&
        (verified.refundStatus === 'REFUND_SUCCESS' || verified.refundStatus === 'SUCCESS')
      ) {
        trade.status = 'refunded';
      }
    }
    return verified;
  }
}
