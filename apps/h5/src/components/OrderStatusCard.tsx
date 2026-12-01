/**
 * @ktt/h5 / components / OrderStatusCard —— 订单状态卡（ARCH_SPEC_redesign_v2 §1.5）
 *
 * 替代已删除的通用 OrderPage：住宿/代搜下单后，在对应屏幕内以卡片展示订单状态。
 * 容器常驻（data-testid="order-status-card"），loading/错误/内容在内部切换，便于深链态定位。
 * 取数：hotel -> GET /hotel-orders/:id；shopping -> GET /shopping-orders/:id。
 */
import { useLocale } from '../lib/i18n.ts';
import { apiFetch, type HotelOrderGetData } from '../lib/api.ts';
import { useAsync } from '../lib/use-async.ts';

interface OrderViewData {
  order: { orderNo: string; status: string; totalPayableFen: number };
  payment?: { paymentNo: string } | null;
}

export function OrderStatusCard(props: { orderId: string; type: 'hotel' | 'shopping' }) {
  const { t } = useLocale();

  const state = useAsync<OrderViewData>(
    async () => {
      if (props.type === 'shopping') {
        return apiFetch<OrderViewData>('/shopping-orders/' + props.orderId);
      }
      const data = await apiFetch<HotelOrderGetData>('/hotel-orders/' + props.orderId);
      return { order: data.order, payment: data.payment };
    },
    [props.orderId, props.type],
  );

  const view = state.data?.order ?? null;
  const paymentNo = state.data?.payment?.paymentNo ?? null;

  return (
    <div className="order-card" data-testid="order-status-card">
      {state.loading && !view ? (
        <p className="ktt-muted">{t('order.loading')}</p>
      ) : state.error ? (
        <div className="ktt-notice">{t('order.notFound')}</div>
      ) : view ? (
        <>
          <div className="row-between">
            <span className="card-head">{t('order.title')}</span>
            <span className="chip chip-cream">{t('status.' + view.status)}</span>
          </div>
          <div className="col" style={{ gap: 9 }}>
            <dl className="kv-row">
              <dt>{t('order.orderNo')}</dt>
              <dd data-testid="order-no">{view.orderNo}</dd>
            </dl>
            <dl className="kv-row">
              <dt>{t('order.status')}</dt>
              <dd data-testid="order-status">{t('status.' + view.status)}</dd>
            </dl>
            <dl className="kv-row">
              <dt>{t('order.amount')}</dt>
              <dd data-testid="order-amount">¥{(view.totalPayableFen / 100).toFixed(2)}</dd>
            </dl>
            {paymentNo ? (
              <dl className="kv-row">
                <dt>{t('order.payment')}</dt>
                <dd>{paymentNo}</dd>
              </dl>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
