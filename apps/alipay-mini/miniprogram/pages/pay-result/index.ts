/**
 * pages/pay-result —— 支付执行与结果页
 *
 * 支付成功的唯一事实来源是服务端；本页只展示 PaymentService 返回的服务端确认结果。
 * 桩模式（无小程序 AppID/商户号）会显示明确提示，绝不伪造“已支付”。
 */
import { createTranslator } from '@ktt/i18n';
import type { KttApp } from '../../services/index';
import type { PayOutcome } from '../../services/payment';

interface PayResultData {
  title: string;
  paying: boolean;
  outcomeText: string;
  detailText: string;
  serverConfirmedText: string;
  stubNotice: string;
  showStubNotice: boolean;
  payLabel: string;
  orderLabel: string;
  refreshLabel: string;
  canRetry: boolean;
  loading: boolean;
  error: string;
}

interface PayResultPage {
  data: PayResultData;
  onLoad(query: Record<string, string | undefined>): void;
  onRetry(): void;
  onBackToOrders(): void;
  pay(): void;
}

interface PayState {
  orderId: string;
  type: 'hotel' | 'shopping';
}

const state: PayState = { orderId: '', type: 'hotel' };

const OUTCOME_KEYS: Record<PayOutcome, string> = {
  paid: 'mini.pay.success',
  pending: 'mini.pay.processing',
  cancelled: 'mini.pay.cancelled',
  failed: 'mini.pay.failed',
};

Page<PayResultPage>({
  data: {
    title: '',
    paying: false,
    outcomeText: '',
    detailText: '',
    serverConfirmedText: '',
    stubNotice: '',
    showStubNotice: false,
    payLabel: '',
    orderLabel: '',
    refreshLabel: '',
    canRetry: false,
    loading: false,
    error: '',
  },
  onLoad(query) {
    const app = getApp<KttApp>();
    const t = createTranslator(app.services.store.getLocale());
    state.orderId = query.orderId ?? '';
    state.type = query.type === 'shopping' ? 'shopping' : 'hotel';
    this.setData({
      title: t('mini.pay.resultTitle'),
      payLabel: t('mini.pay.now'),
      orderLabel: t('order.orderNo'),
      refreshLabel: t('order.refresh'),
      stubNotice: t('mini.pay.stubNotice'),
      showStubNotice: app.services.tradePay.mode === 'stub',
    });
    if (query.autoPay === '1') {
      this.pay();
    }
  },
  pay() {
    const app = getApp<KttApp>();
    const t = createTranslator(app.services.store.getLocale());
    this.setData({ paying: true, loading: true, error: '', canRetry: false });
    app.services.payments
      .payOrder({ type: state.type, orderId: state.orderId })
      .then((result) => {
        this.setData({
          paying: false,
          loading: false,
          outcomeText: t(OUTCOME_KEYS[result.outcome]),
          detailText: result.orderStatus ? t('order.status') + ': ' + t('status.' + result.orderStatus) : '',
          serverConfirmedText: result.serverConfirmed ? t('status.paid') : '',
          canRetry: result.outcome !== 'paid',
        });
      })
      .catch((error: unknown) => {
        const offline = error instanceof Error && (error as { code?: string }).code === 'NETWORK';
        this.setData({
          paying: false,
          loading: false,
          error: offline ? t('chat.errorNetwork') : t('chat.errorGeneric'),
          canRetry: true,
        });
      });
  },
  onRetry() {
    this.pay();
  },
  onBackToOrders() {
    getApp<KttApp>().services.host.redirectTo('pages/orders/index');
  },
});
