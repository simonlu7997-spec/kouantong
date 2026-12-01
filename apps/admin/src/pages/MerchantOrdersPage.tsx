import { useState } from 'react';
import {
  App,
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { HOTEL_ORDER_STATUS_LABEL, statusLabel } from '../lib/constants.ts';
import { formatDateTime, formatFen } from '../lib/format.ts';
import { useAsync } from '../lib/use-async.ts';
import { useSession } from '../app/session.tsx';
import { hasPermission } from '../lib/rbac.ts';

interface HotelOrderRow {
  orderId: string;
  orderNo: string;
  checkIn: string;
  checkOut: string;
  guestCount?: number;
  roomCount: number;
  totalPayableFen: number;
  depositFen?: number;
  status: string;
  paymentMode?: 'online_split' | 'pay_at_hotel' | null;
  createdAt: string;
}

interface OrderListData {
  items: HotelOrderRow[];
  nextCursor: string | null;
}

const PAYMENT_LABEL: Record<string, string> = { online_split: '在线支付', pay_at_hotel: '到店现付' };

export function MerchantOrdersPage() {
  const { user } = useSession();
  const { message } = App.useApp();
  const canRespond = user ? hasPermission(user.role, 'merchant.order.respond') : false;
  const [status, setStatus] = useState('');
  const [detail, setDetail] = useState<HotelOrderRow | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('商家无法接待');
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [form] = Form.useForm();

  const { data, error, loading, reload } = useAsync(
    () =>
      apiFetch<OrderListData>(
        '/merchant/hotel/orders' + (status ? '?' + new URLSearchParams({ status }).toString() : ''),
      ),
    [status],
  );

  const decide = async (row: HotelOrderRow, accepted: boolean, reason?: string) => {
    await apiFetch('/merchant/hotel/orders/' + row.orderId + '/confirm', {
      method: 'POST',
      headers: withIdempotency(),
      body: { accepted, ...(accepted ? {} : { reason: reason ?? '商家无法接待' }) },
    });
    message.success(accepted ? '已确认接单' : '已拒绝');
    setRejectOpen(false);
    setDetail(null);
    reload();
  };

  const checkIn = async (row: HotelOrderRow) => {
    await apiFetch('/merchant/hotel/orders/' + row.orderId + '/check-in', {
      method: 'POST',
      headers: withIdempotency(),
      body: { checkedInAt: new Date().toISOString() },
    });
    message.success('已登记入住');
    setDetail(null);
    reload();
  };

  const checkOut = async () => {
    if (!detail) return;
    const values = await form.validateFields();
    await apiFetch('/merchant/hotel/orders/' + detail.orderId + '/check-out', {
      method: 'POST',
      headers: withIdempotency(),
      body: {
        checkedOutAt: new Date().toISOString(),
        depositDisposition: values.depositDisposition,
        ...(values.note ? { note: values.note } : {}),
      },
    });
    message.success('已登记离店');
    setCheckoutOpen(false);
    setDetail(null);
    reload();
  };

  const columns: TableColumnsType<HotelOrderRow> = [
    { title: '订单号', dataIndex: 'orderNo', width: 200 },
    { title: '入住', dataIndex: 'checkIn', width: 110 },
    { title: '离店', dataIndex: 'checkOut', width: 110 },
    { title: '房数', dataIndex: 'roomCount', width: 70 },
    {
      title: '支付方式',
      dataIndex: 'paymentMode',
      width: 110,
      render: (value: string | null | undefined) => (value ? PAYMENT_LABEL[value] ?? value : '—'),
    },
    { title: '应付', dataIndex: 'totalPayableFen', width: 110, render: (value: number) => formatFen(value) },
    { title: '状态', dataIndex: 'status', width: 150, render: (value: string) => <Tag>{statusLabel(HOTEL_ORDER_STATUS_LABEL, value)}</Tag> },
    { title: '创建', dataIndex: 'createdAt', width: 170, render: (value: string) => formatDateTime(value) },
    {
      title: '操作',
      width: 200,
      render: (_value, row) => (
        <Space>
          <Button size="small" onClick={() => setDetail(row)} data-testid="merchant-order-detail">
            详情
          </Button>
          {canRespond && row.status === 'paid' ? (
            <>
              <Button size="small" type="primary" onClick={() => void decide(row, true)} data-testid="merchant-order-confirm">
                确认
              </Button>
              <Button size="small" danger onClick={() => { setDetail(row); setRejectOpen(true); }} data-testid="merchant-order-reject">
                拒绝
              </Button>
            </>
          ) : null}
          {canRespond && row.status === 'merchant_confirmed' ? (
            <Button size="small" onClick={() => void checkIn(row)} data-testid="merchant-order-checkin">
              入住
            </Button>
          ) : null}
          {canRespond && row.status === 'checked_in' ? (
            <Button size="small" onClick={() => { setDetail(row); form.setFieldsValue({ depositDisposition: 'none' }); setCheckoutOpen(true); }} data-testid="merchant-order-checkout">
              离店
            </Button>
          ) : null}
        </Space>
      ),
    },
  ];

  return (
    <div className="ktt-admin-page" data-testid="merchant-orders-page">
      <Typography.Title level={4}>订单处理（本商家）</Typography.Title>
      <div className="ktt-admin-toolbar">
        <Select
          allowClear
          placeholder="按状态筛选"
          style={{ width: 240 }}
          value={status || undefined}
          onChange={(value) => setStatus(value ?? '')}
          options={[
            { value: 'paid', label: '已支付待确认' },
            { value: 'pending_merchant_confirmation', label: '到店现付待确认' },
            { value: 'merchant_confirmed', label: '已确认' },
            { value: 'checked_in', label: '已入住' },
            { value: 'completed', label: '已完成' },
            { value: 'refund_pending', label: '退款中' },
            { value: 'cancelled', label: '已取消' },
          ]}
        />
      </div>
      {error ? <Typography.Paragraph type="danger" data-testid="page-error">{error}</Typography.Paragraph> : null}
      <Table<HotelOrderRow> rowKey="orderId" loading={loading} columns={columns} dataSource={data?.items ?? []} pagination={false} />

      <Drawer
        open={detail !== null && !rejectOpen && !checkoutOpen}
        onClose={() => setDetail(null)}
        title={detail ? '订单 ' + detail.orderNo : '订单详情'}
        width={480}
      >
        {detail ? (
          <>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="状态">{statusLabel(HOTEL_ORDER_STATUS_LABEL, detail.status)}</Descriptions.Item>
              <Descriptions.Item label="入住 / 离店">{detail.checkIn} → {detail.checkOut}</Descriptions.Item>
              <Descriptions.Item label="房数 / 人数">{detail.roomCount} 间 / {detail.guestCount ?? '—'} 人</Descriptions.Item>
              <Descriptions.Item label="支付方式">{detail.paymentMode ? PAYMENT_LABEL[detail.paymentMode] : '—'}</Descriptions.Item>
              <Descriptions.Item label="应付">{formatFen(detail.totalPayableFen)}</Descriptions.Item>
              <Descriptions.Item label="押金">{formatFen(detail.depositFen ?? 0)}</Descriptions.Item>
              <Descriptions.Item label="创建时间">{formatDateTime(detail.createdAt)}</Descriptions.Item>
            </Descriptions>
            {canRespond && detail.status === 'paid' ? (
              <Space style={{ marginTop: 16 }}>
                <Button type="primary" onClick={() => void decide(detail, true)}>确认接单</Button>
                <Button danger onClick={() => setRejectOpen(true)}>拒绝</Button>
              </Space>
            ) : null}
            {canRespond && detail.status === 'merchant_confirmed' ? (
              <Button style={{ marginTop: 16 }} onClick={() => void checkIn(detail)}>登记入住</Button>
            ) : null}
            {canRespond && detail.status === 'checked_in' ? (
              <Button style={{ marginTop: 16 }} onClick={() => { form.setFieldsValue({ depositDisposition: 'none' }); setCheckoutOpen(true); }}>
                登记离店
              </Button>
            ) : null}
          </>
        ) : null}
      </Drawer>

      <Modal
        open={rejectOpen}
        title="拒绝接单"
        onCancel={() => setRejectOpen(false)}
        onOk={() => detail && void decide(detail, false, rejectReason)}
        okText="确认拒绝"
        okButtonProps={{ danger: true }}
      >
        <Typography.Paragraph type="secondary">拒绝原因会写入审计，用户侧只看到受控文案。</Typography.Paragraph>
        <Input.TextArea
          rows={3}
          maxLength={200}
          value={rejectReason}
          onChange={(event) => setRejectReason(event.target.value)}
          data-testid="merchant-reject-reason"
        />
      </Modal>

      <Modal
        open={checkoutOpen}
        title="登记离店"
        onCancel={() => setCheckoutOpen(false)}
        onOk={() => void checkOut()}
        okText="确认离店"
      >
        <Form form={form} layout="vertical">
          <Form.Item name="depositDisposition" label="押金处理" rules={[{ required: true, message: '请选择押金处理方式' }]}>
            <Select
              options={[
                { value: 'none', label: '无押金' },
                { value: 'refunded_offline', label: '线下已退还' },
                { value: 'charged_offline', label: '线下已补收' },
              ]}
            />
          </Form.Item>
          <Form.Item name="note" label="备注（可空）">
            <Input.TextArea rows={2} maxLength={200} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
