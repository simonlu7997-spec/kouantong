import { describe, expect, it } from 'vitest';
import { MemoryHost, type TradePayOutcome } from '../miniprogram/services/host';
import {
  createTradePayPort,
  MyTradePayPort,
  PaymentService,
  StubTradePayPort,
  TRADE_PAY_RESULT,
} from '../miniprogram/services/payment';
import type { OrdersGateway, PaymentIntent } from '../miniprogram/services/orders';
import { VISITOR_ID } from './helpers';

const INTENT: PaymentIntent = {
  paymentNo: 'P1',
  alipayTradeParams: { tradeNo: 'T1' },
  expiresAt: '2026-10-08T10:15:00Z',
};

/** 内存订单网关：按脚本返回订单快照。 */
function gateway(scripts: Array<{ orderStatus: string; paymentStatus: string | null }>): OrdersGateway {
  let index = 0;
  const snapshot = () => scripts[Math.min(index++, scripts.length - 1)]!;
  return {
    createHotelPaymentIntent: () => Promise.resolve(INTENT),
    createShoppingPaymentIntent: () => Promise.resolve({ ...INTENT, paymentNo: 'P2' }),
    getHotelOrder: () => {
      const s = snapshot();
      return Promise.resolve({
        order: { orderId: VISITOR_ID, orderNo: 'HT1', merchantId: VISITOR_ID, roomTypeId: VISITOR_ID, checkIn: '2026-10-09', checkOut: '2026-10-10', guestCount: 1, roomCount: 1, nightlyPriceFen: 1, roomAmountFen: 1, depositFen: 0, commissionFen: 0, totalPayableFen: 1, status: s.orderStatus, holdExpiresAt: null, version: 1, createdAt: '2026-10-08T10:00:00Z' },
        payment: s.paymentStatus ? { paymentNo: 'P1', status: s.paymentStatus, amountFen: 1, paidAt: null } : null,
        splits: [],
      });
    },
    getShoppingOrder: () => {
      const s = snapshot();
      return Promise.resolve({
        order: { orderId: VISITOR_ID, orderNo: 'SH1', totalPayableFen: 1, status: s.orderStatus, paymentMode: 'alipay_split', version: 1, createdAt: '2026-10-08T10:00:00Z' },
        ...(s.paymentStatus ? { payment: { paymentNo: 'P2', status: s.paymentStatus, amountFen: 1, paidAt: null } } : {}),
      });
    },
  };
}

function service(outcome: TradePayOutcome, scripts: Array<{ orderStatus: string; paymentStatus: string | null }>) {
  const port = new StubTradePayPort({ outcome });
  const payments = new PaymentService({
    orders: gateway(scripts),
    tradePay: port,
    sleep: () => Promise.resolve(),
  });
  return { payments, port };
}

describe('支付桩（可插拔 my.tradePay）', () => {
  it('桩默认结果为“处理中”，绝不默认成功', async () => {
    const port = new StubTradePayPort();
    const result = await port.tradePay({ tradeNo: 'T1' });
    expect(port.mode).toBe('stub');
    expect(result.resultCode).toBe(TRADE_PAY_RESULT.processing);
  });

  it('客户端成功但服务端未确认 → pending（以服务端为准）', async () => {
    const { payments } = service({ resultCode: TRADE_PAY_RESULT.success }, [{ orderStatus: 'pending_payment', paymentStatus: 'pending' }]);
    const result = await payments.payOrder({ type: 'hotel', orderId: VISITOR_ID, maxWaitMs: 1 });
    expect(result.outcome).toBe('pending');
    expect(result.serverConfirmed).toBe(false);
  });

  it('服务端确认支付成功 → paid / serverConfirmed', async () => {
    const { payments } = service({ resultCode: TRADE_PAY_RESULT.success }, [
      { orderStatus: 'pending_payment', paymentStatus: 'pending' },
      { orderStatus: 'paid', paymentStatus: 'succeeded' },
    ]);
    const result = await payments.payOrder({ type: 'hotel', orderId: VISITOR_ID });
    expect(result.outcome).toBe('paid');
    expect(result.serverConfirmed).toBe(true);
    expect(result.paymentStatus).toBe('succeeded');
  });

  it('用户取消（6001）→ cancelled，且不轮询', async () => {
    const { payments, port } = service({ resultCode: TRADE_PAY_RESULT.cancelled }, [{ orderStatus: 'pending_payment', paymentStatus: 'pending' }]);
    const result = await payments.payOrder({ type: 'hotel', orderId: VISITOR_ID });
    expect(result.outcome).toBe('cancelled');
    expect(result.serverConfirmed).toBe(false);
    expect(port.calls.length).toBe(1);
  });

  it('tradePay 失败（4000）→ failed', async () => {
    const { payments } = service({ resultCode: TRADE_PAY_RESULT.failed }, [{ orderStatus: 'pending_payment', paymentStatus: 'pending' }]);
    const result = await payments.payOrder({ type: 'hotel', orderId: VISITOR_ID, maxWaitMs: 1 });
    expect(result.outcome).toBe('failed');
  });

  it('real 模式使用宿主 my.tradePay（MyTradePayPort）', async () => {
    const host = new MemoryHost({ tradePayOutcome: { resultCode: TRADE_PAY_RESULT.success, tradeNo: 'T1' } });
    const port = createTradePayPort({ mode: 'real', host });
    expect(port).toBeInstanceOf(MyTradePayPort);
    const outcome = await port.tradePay({ tradeNo: 'T1' });
    expect(outcome.resultCode).toBe(TRADE_PAY_RESULT.success);
    expect(host.tradePayCalls.length).toBe(1);
  });

  it('stub 模式返回 StubTradePayPort 且不触碰宿主', async () => {
    const host = new MemoryHost();
    const port = createTradePayPort({ mode: 'stub', host });
    expect(port).toBeInstanceOf(StubTradePayPort);
    await port.tradePay({});
    expect(host.tradePayCalls.length).toBe(0);
  });
});
