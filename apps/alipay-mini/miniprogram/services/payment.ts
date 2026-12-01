/**
 * @ktt/alipay-mini / services / payment —— 支付流程（可插拔 my.tradePay 桩）
 *
 * 重要（ARCH_SPEC §6.3 规则 5）：支付成功的唯一事实来源是服务端（验签通知/主动查询），
 * 客户端 my.tradePay 结果只用于交互提示；本服务在桩/真实两种模式下都**只以服务端订单状态为准**。
 *
 * 模式：
 *  - 'real'：MyTradePayPort → 真实 my.tradePay（需小程序 AppID + 商户号）；
 *  - 'stub'：StubTradePayPort → 本地可插拔结果，不产生真实扣款，也不伪造“已支付”。
 */
import { PAY_POLL_INTERVAL_MS, PAY_POLL_TIMEOUT_MS, TRADE_PAY_MODE, type TradePayMode } from '../config';
import type { MiniHost, TradePayInput, TradePayOutcome } from './host';
import type { OrdersGateway, PaymentIntent } from './orders';

/** my.tradePay resultCode 语义（支付宝开放平台）。 */
export const TRADE_PAY_RESULT = {
  success: '9000',
  processing: '8000',
  cancelled: '6001',
  failed: '4000',
} as const;

export interface TradePayPort {
  readonly mode: TradePayMode;
  tradePay(input: TradePayInput): Promise<TradePayOutcome>;
}

/** 真实 my.tradePay 适配（host 只是透传宿主能力）。 */
export class MyTradePayPort implements TradePayPort {
  readonly mode = 'real' as const;
  private readonly host: MiniHost;

  constructor(host: MiniHost) {
    this.host = host;
  }

  tradePay(input: TradePayInput): Promise<TradePayOutcome> {
    return this.host.tradePay(input);
  }
}

/** 可插拔桩：无 AppID/商户号时驱动完整流程；结果由调用方给定（默认“处理中”）。 */
export class StubTradePayPort implements TradePayPort {
  readonly mode = 'stub' as const;
  readonly calls: TradePayInput[] = [];
  private readonly outcome: TradePayOutcome;

  constructor(options: { outcome?: TradePayOutcome } = {}) {
    this.outcome = options.outcome ?? { resultCode: TRADE_PAY_RESULT.processing, memo: 'stub_processing' };
  }

  tradePay(input: TradePayInput): Promise<TradePayOutcome> {
    this.calls.push(input);
    return Promise.resolve(this.outcome);
  }
}

export function createTradePayPort(config: { mode: TradePayMode; host: MiniHost }): TradePayPort {
  return config.mode === 'real' ? new MyTradePayPort(config.host) : new StubTradePayPort();
}

export type PayOutcome = 'paid' | 'pending' | 'cancelled' | 'failed';
export type PayOrderType = 'hotel' | 'shopping';

export interface PayOrderInput {
  type: PayOrderType;
  orderId: string;
  returnPath?: string;
  /** 轮询服务端的最长等待（默认 PAY_POLL_TIMEOUT_MS）。 */
  maxWaitMs?: number;
}

export interface PayResult {
  outcome: PayOutcome;
  /** 服务端确认已支付（唯一事实来源）。 */
  serverConfirmed: boolean;
  clientResultCode: string;
  orderStatus: string | null;
  paymentStatus: string | null;
  paymentNo: string | null;
  intent: PaymentIntent;
  raw: TradePayOutcome;
}

export interface PaymentServiceDeps {
  orders: OrdersGateway;
  tradePay: TradePayPort;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

interface OrderSnapshot {
  orderStatus: string | null;
  paymentStatus: string | null;
  paymentNo: string | null;
}

const PAID_ORDER_STATUSES = new Set([
  'paid',
  'merchant_confirmed',
  'checked_in',
  'completed',
]);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class PaymentService {
  private readonly deps: PaymentServiceDeps;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(deps: PaymentServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
    this.sleep = deps.sleep ?? defaultSleep;
  }

  readonly portMode: TradePayMode = TRADE_PAY_MODE;

  /** 订单确认页 → 支付：创建（或复用）支付意图 → 调起 tradePay → 轮询服务端确认。 */
  async payOrder(input: PayOrderInput): Promise<PayResult> {
    const intent =
      input.type === 'hotel'
        ? await this.deps.orders.createHotelPaymentIntent(input.orderId, input.returnPath)
        : await this.deps.orders.createShoppingPaymentIntent(input.orderId, input.returnPath);

    const tradeInput: TradePayInput = {};
    const orderStr = intent.alipayTradeParams.orderStr;
    const tradeNo = intent.alipayTradeParams.tradeNo ?? intent.alipayTradeParams.tradeNO;
    if (orderStr) tradeInput.orderStr = orderStr;
    if (tradeNo) tradeInput.tradeNo = tradeNo;

    const raw = await this.deps.tradePay.tradePay(tradeInput);
    const clientResultCode = raw.resultCode;

    // 用户取消：不轮询，直接返回 cancelled（服务端订单仍待支付，可重试）。
    if (clientResultCode === TRADE_PAY_RESULT.cancelled) {
      const snapshot = await this.readOrder(input.type, input.orderId);
      return this.build('cancelled', false, clientResultCode, snapshot, intent, raw);
    }

    const deadline = this.now().getTime() + (input.maxWaitMs ?? PAY_POLL_TIMEOUT_MS);
    let snapshot = await this.readOrder(input.type, input.orderId);
    while (!this.isSettled(snapshot) && this.now().getTime() < deadline) {
      await this.sleep(PAY_POLL_INTERVAL_MS);
      snapshot = await this.readOrder(input.type, input.orderId);
    }

    if (this.isPaid(snapshot)) {
      return this.build('paid', true, clientResultCode, snapshot, intent, raw);
    }
    if (clientResultCode === TRADE_PAY_RESULT.processing || clientResultCode === TRADE_PAY_RESULT.success) {
      // 客户端说成功但服务端未确认：以服务端为准，保持 pending。
      return this.build('pending', false, clientResultCode, snapshot, intent, raw);
    }
    return this.build('failed', false, clientResultCode, snapshot, intent, raw);
  }

  /** 只读查询订单（用于详情页刷新）。 */
  async readOrder(type: PayOrderType, orderId: string): Promise<OrderSnapshot> {
    if (type === 'hotel') {
      const data = await this.deps.orders.getHotelOrder(orderId);
      return {
        orderStatus: data.order.status,
        paymentStatus: data.payment?.status ?? null,
        paymentNo: data.payment?.paymentNo ?? null,
      };
    }
    const data = await this.deps.orders.getShoppingOrder(orderId);
    return {
      orderStatus: data.order.status,
      paymentStatus: data.payment?.status ?? null,
      paymentNo: data.payment?.paymentNo ?? null,
    };
  }

  private isPaid(snapshot: OrderSnapshot): boolean {
    return snapshot.paymentStatus === 'succeeded' || (snapshot.orderStatus !== null && PAID_ORDER_STATUSES.has(snapshot.orderStatus));
  }

  private isSettled(snapshot: OrderSnapshot): boolean {
    if (this.isPaid(snapshot)) return true;
    return (
      snapshot.orderStatus === 'cancelled' ||
      snapshot.orderStatus === 'expired' ||
      snapshot.paymentStatus === 'failed' ||
      snapshot.paymentStatus === 'closed'
    );
  }

  private build(
    outcome: PayOutcome,
    serverConfirmed: boolean,
    clientResultCode: string,
    snapshot: OrderSnapshot,
    intent: PaymentIntent,
    raw: TradePayOutcome,
  ): PayResult {
    return {
      outcome,
      serverConfirmed,
      clientResultCode,
      orderStatus: snapshot.orderStatus,
      paymentStatus: snapshot.paymentStatus,
      paymentNo: snapshot.paymentNo,
      intent,
      raw,
    };
  }
}
