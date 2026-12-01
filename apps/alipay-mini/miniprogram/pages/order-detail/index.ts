/**
 * pages/order-detail —— 订单详情（住宿/代搜），支持继续支付
 */
import { createTranslator } from '@ktt/i18n';
import type { KttApp } from '../../services/index';

interface OrderDetailData {
  title: string;
  orderNo: string;
  statusLabel: string;
  statusText: string;
  amountLabel: string;
  amountText: string;
  paymentLabel: string;
  paymentNo: string;
  paymentStatusText: string;
  payLabel: string;
  refreshLabel: string;
  canPay: boolean;
  loading: boolean;
  error: string;
}

interface OrderDetailPage {
  data: OrderDetailData;
  onLoad(query: Record<string, string | undefined>): void;
  refresh(): void;
  onRefresh(): void;
  onPay(): void;
}

interface DetailState {
  orderId: string;
  type: 'hotel' | 'shopping';
}

const state: DetailState = { orderId: '', type: 'hotel' };

function fen(value: number): string {
  return '¥' + (value / 100).toFixed(2);
}

Page<OrderDetailPage>({
  data: {
    title: '',
    orderNo: '',
    statusLabel: '',
    statusText: '',
    amountLabel: '',
    amountText: '',
    paymentLabel: '',
    paymentNo: '',
    paymentStatusText: '',
    payLabel: '',
    refreshLabel: '',
    canPay: false,
    loading: false,
    error: '',
  },
  onLoad(query) {
    const app = getApp<KttApp>();
    const t = createTranslator(app.services.store.getLocale());
    state.orderId = query.orderId ?? '';
    state.type = query.type === 'shopping' ? 'shopping' : 'hotel';
    this.setData({
      title: t('order.title'),
      statusLabel: t('order.status'),
      amountLabel: t('order.amount'),
      paymentLabel: t('order.payment'),
      payLabel: t('mini.pay.now'),
      refreshLabel: t('order.refresh'),
    });
    this.refresh();
  },
  refresh() {
    const app = getApp<KttApp>();
    const t = createTranslator(app.services.store.getLocale());
    this.setData({ loading: true, error: '' });
    const request =
      state.type === 'hotel'
        ? app.services.orders.getHotelOrder(state.orderId).then((data) => ({
            orderNo: data.order.orderNo,
            status: data.order.status,
            amountFen: data.order.totalPayableFen,
            paymentNo: data.payment?.paymentNo ?? '',
            paymentStatus: data.payment?.status ?? '',
          }))
        : app.services.orders.getShoppingOrder(state.orderId).then((data) => ({
            orderNo: data.order.orderNo,
            status: data.order.status,
            amountFen: data.order.totalPayableFen,
            paymentNo: data.payment?.paymentNo ?? '',
            paymentStatus: data.payment?.status ?? '',
          }));
    request
      .then((view) => {
        this.setData({
          loading: false,
          orderNo: view.orderNo,
          statusText: t('status.' + view.status),
          amountText: fen(view.amountFen),
          paymentNo: view.paymentNo,
          paymentStatusText: view.paymentStatus ? t('status.' + view.paymentStatus) : '',
          canPay: view.status === 'pending_payment',
        });
      })
      .catch(() => {
        this.setData({ loading: false, error: t('order.notFound') });
      });
  },
  onRefresh() {
    this.refresh();
  },
  onPay() {
    const app = getApp<KttApp>();
    app.services.host.navigateTo(
      'pages/pay-result/index?type=' + state.type + '&orderId=' + state.orderId + '&autoPay=1',
    );
  },
});
