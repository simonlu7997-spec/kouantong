/**
 * pages/orders —— 订单列表（GET /me/orders，type=hotel|shopping）
 */
import { createTranslator } from '@ktt/i18n';
import type { KttApp } from '../../services/index';

interface OrderRow {
  orderId: string;
  orderNo: string;
  type: 'hotel' | 'shopping';
  statusText: string;
  amountText: string;
}

interface OrdersData {
  title: string;
  hotelTabLabel: string;
  shoppingTabLabel: string;
  activeType: 'hotel' | 'shopping';
  items: OrderRow[];
  loading: boolean;
  emptyText: string;
  showEmpty: boolean;
  error: string;
}

interface OrdersPage {
  data: OrdersData;
  onLoad(): void;
  onShow(): void;
  switchTab(event: { currentTarget: { dataset: { type?: string } } }): void;
  openDetail(event: { currentTarget: { dataset: { id?: string; type?: string } } }): void;
  load(type: 'hotel' | 'shopping'): void;
}

function fen(value: number): string {
  return '¥' + (value / 100).toFixed(2);
}

Page<OrdersPage>({
  data: {
    title: '',
    hotelTabLabel: '',
    shoppingTabLabel: '',
    activeType: 'hotel',
    items: [],
    loading: false,
    emptyText: '',
    showEmpty: false,
    error: '',
  },
  onLoad() {
    const app = getApp<KttApp>();
    const t = createTranslator(app.services.store.getLocale());
    this.setData({
      title: t('nav.orders'),
      hotelTabLabel: t('hotel.title'),
      shoppingTabLabel: t('shopping.title'),
      emptyText: t('mini.orders.empty'),
    });
    app.services.auth
      .ensure(app.services.store.getLocale())
      .then(() => this.load('hotel'))
      .catch(() => {
        app.services.host.redirectTo('pages/auth/index');
      });
  },
  onShow() {
    if (this.data.title) this.load(this.data.activeType);
  },
  switchTab(event) {
    const type = event.currentTarget.dataset.type === 'shopping' ? 'shopping' : 'hotel';
    this.load(type);
  },
  openDetail(event) {
    const orderId = event.currentTarget.dataset.id ?? '';
    const type = event.currentTarget.dataset.type === 'shopping' ? 'shopping' : 'hotel';
    getApp<KttApp>().services.host.navigateTo(
      'pages/order-detail/index?type=' + type + '&orderId=' + orderId,
    );
  },
  load(type) {
    const app = getApp<KttApp>();
    const t = createTranslator(app.services.store.getLocale());
    this.setData({ loading: true, error: '', activeType: type });
    app.services.orders
      .listMyOrders(type)
      .then((page) => {
        const items: OrderRow[] = page.items.map((item) => ({
          orderId: item.orderId,
          orderNo: item.orderNo,
          type: item.type,
          statusText: t('status.' + item.status),
          amountText: fen(item.totalPayableFen),
        }));
        this.setData({ loading: false, items, showEmpty: items.length === 0 });
      })
      .catch((error: unknown) => {
        const offline = error instanceof Error && error.name === 'ApiError' && (error as { code?: string }).code === 'NETWORK';
        this.setData({
          loading: false,
          error: offline ? t('chat.errorNetwork') : t('chat.errorGeneric'),
        });
      });
  },
});
