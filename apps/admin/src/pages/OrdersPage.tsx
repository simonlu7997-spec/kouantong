import { useState } from 'react';
import { App, Button, Input, Modal, Popconfirm, Space, Table, Tabs, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { HOTEL_ORDER_STATUS_LABEL, SHOPPING_ORDER_STATUS_LABEL, statusLabel } from '../lib/constants.ts';
import { formatDateTime, formatFen } from '../lib/format.ts';
import { useAsync } from '../lib/use-async.ts';

interface AdminOrder {
  orderId: string;
  orderNo: string;
  type: 'hotel' | 'shopping';
  merchantId: string | null;
  status: string;
  totalPayableFen: number;
  createdAt: string;
}

interface OrderListData {
  items: AdminOrder[];
  nextCursor: string | null;
}

const HOTEL_ACTIONS = ['confirm', 'cancel', 'refund'] as const;

export function OrdersPage() {
  const { message } = App.useApp();
  const [type, setType] = useState<'hotel' | 'shopping'>('hotel');
  const [status, setStatus] = useState('');
  const [overrideFor, setOverrideFor] = useState<AdminOrder | null>(null);
  const [reason, setReason] = useState('');

  const { data, error, loading, reload } = useAsync(
    () =>
      apiFetch<OrderListData>(
        '/admin/orders?' +
          new URLSearchParams({ type, ...(status ? { status } : {}) }).toString(),
      ),
    [type, status],
  );

  const override = async (action: (typeof HOTEL_ACTIONS)[number]) => {
    if (!overrideFor) return;
    await apiFetch('/admin/hotel-orders/' + overrideFor.orderId + '/override', {
      method: 'POST',
      headers: withIdempotency(),
      body: { action, reason: reason || '运营强力干预（Task 22）' },
    });
    message.success('订单已' + action);
    setOverrideFor(null);
    setReason('');
    reload();
  };

  const columns: TableColumnsType<AdminOrder> = [
    { title: '订单号', dataIndex: 'orderNo', width: 200 },
    { title: '商家', dataIndex: 'merchantId', render: (value: string | null) => value ?? '—' },
    {
      title: '状态',
      dataIndex: 'status',
      width: 140,
      render: (value: string, row) => (
        <Tag>{statusLabel(row.type === 'hotel' ? HOTEL_ORDER_STATUS_LABEL : SHOPPING_ORDER_STATUS_LABEL, value)}</Tag>
      ),
    },
    { title: '应付', dataIndex: 'totalPayableFen', width: 120, render: (value: number) => formatFen(value) },
    { title: '创建时间', dataIndex: 'createdAt', width: 180, render: (value: string) => formatDateTime(value) },
    {
      title: '操作',
      width: 220,
      render: (_value, row) =>
        row.type === 'hotel' ? (
          <Space>
            <Button size="small" data-testid="order-override-confirm" onClick={() => setOverrideFor(row)}>
              强制处理
            </Button>
          </Space>
        ) : (
          <Typography.Text type="secondary">代搜订单由派单流程处理</Typography.Text>
        ),
    },
  ];

  return (
    <div className="ktt-admin-page" data-testid="orders-page">
      <Typography.Title level={4}>订单管理</Typography.Title>
      <Tabs
        activeKey={type}
        onChange={(key) => setType(key as 'hotel' | 'shopping')}
        items={[
          { key: 'hotel', label: '住宿订单' },
          { key: 'shopping', label: '代搜订单' },
        ]}
      />
      <div className="ktt-admin-toolbar">
        <Input.Search data-testid="order-status-filter" placeholder="按状态筛选" style={{ width: 240 }} onSearch={setStatus} allowClear />
      </div>
      {error ? <Typography.Paragraph type="danger" data-testid="page-error">{error}</Typography.Paragraph> : null}
      <Table<AdminOrder> rowKey="orderId" loading={loading} columns={columns} dataSource={data?.items ?? []} pagination={false} />

      <Modal title="住宿订单强力干预（写审计）" open={overrideFor !== null} onCancel={() => setOverrideFor(null)} footer={null} destroyOnClose>
        <Input.TextArea data-testid="override-reason" rows={2} placeholder="原因（必填，写审计）" value={reason} onChange={(event) => setReason(event.target.value)} />
        <Space style={{ marginTop: 12 }}>
          {HOTEL_ACTIONS.map((action) => (
            <Popconfirm key={action} title={'确认执行 ' + action + ' ？'} onConfirm={() => void override(action)}>
              <Button data-testid={'override-' + action} type={action === 'confirm' ? 'primary' : 'default'} danger={action !== 'confirm'}>
                {action}
              </Button>
            </Popconfirm>
          ))}
        </Space>
      </Modal>
    </div>
  );
}
