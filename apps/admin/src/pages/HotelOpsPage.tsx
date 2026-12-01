import { useMemo, useState } from 'react';
import { Alert, Button, Card, DatePicker, Input, InputNumber, Modal, Space, Statistic, Table, Tabs, Tag, Typography, message } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';
import { useAsync } from '../lib/use-async.ts';

interface HealthRow {
  merchantId: string;
  merchantName: string;
  roomTypeCount: number;
  expectedDays: number;
  missingDays: number;
  unavailableDays: number;
  staleDays: number;
  lastUpdatedAt: string | null;
}

interface HealthData {
  days: number;
  items: HealthRow[];
}

interface ReviewRow {
  reviewId: string;
  orderId: string;
  merchantId: string;
  ratings: Record<string, number>;
  tags: string[];
  text: string | null;
  status: string;
  createdAt: string | null;
}

interface MetricsData {
  from: string;
  to: string;
  orderStatus: Record<string, number>;
  ordersTotal: number;
  paidOrders: number;
  completedOrders: number;
  reviewCount: number;
  events: Record<string, number>;
}

const STATUS_LABEL: Record<string, string> = {
  pending_inventory: '锁定房态',
  pending_payment: '待支付',
  pending_merchant_confirmation: '待确认（到店现付）',
  paid: '已支付',
  merchant_confirmed: '已确认',
  checked_in: '已入住',
  completed: '已完成',
  cancelled: '已取消',
  refund_pending: '退款中',
  refunded: '已退款',
  expired: '已超时',
};

function today(offsetDays = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

export function HotelOpsPage() {
  const [days, setDays] = useState(30);
  const [from, setFrom] = useState(today(-29));
  const [to, setTo] = useState(today());

  const health = useAsync(() => apiFetch<HealthData>('/admin/hotel/inventory-health?days=' + days), [days]);
  const [reviewStatus, setReviewStatus] = useState<'pending' | 'published' | 'hidden'>('pending');
  const reviews = useAsync(
    () => apiFetch<{ items: ReviewRow[] }>('/admin/hotel-reviews?status=' + reviewStatus),
    [reviewStatus],
  );
  const [hideTarget, setHideTarget] = useState<ReviewRow | null>(null);
  const [hideReason, setHideReason] = useState('');

  const moderate = async (row: ReviewRow, action: 'publish' | 'hide', reason?: string): Promise<void> => {
    try {
      await apiFetch('/admin/hotel-reviews/' + row.reviewId + '/moderate', {
        method: 'POST',
        body: { action, ...(reason ? { reason } : {}) },
      });
      message.success(action === 'publish' ? '已通过' : '已隐藏');
      setHideTarget(null);
      setHideReason('');
      reviews.reload();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '操作失败');
    }
  };
  const metrics = useAsync(
    () => apiFetch<MetricsData>('/admin/hotel/metrics?from=' + from + '&to=' + to),
    [from, to],
  );

  const problemRows = useMemo(
    () => (health.data?.items ?? []).filter((row) => row.missingDays > 0 || row.unavailableDays > 0 || row.staleDays > 0),
    [health.data],
  );

  const healthColumns: TableColumnsType<HealthRow> = [
    { title: '酒店', dataIndex: 'merchantName', width: 220 },
    { title: '房型数', dataIndex: 'roomTypeCount', width: 90 },
    { title: '应覆盖天数', dataIndex: 'expectedDays', width: 110 },
    {
      title: '缺房态天数',
      dataIndex: 'missingDays',
      width: 110,
      render: (value: number) => (value > 0 ? <Tag color="red">{value}</Tag> : <Tag>0</Tag>),
    },
    {
      title: '不可售天数',
      dataIndex: 'unavailableDays',
      width: 110,
      render: (value: number) => (value > 0 ? <Tag color="orange">{value}</Tag> : <Tag>0</Tag>),
    },
    {
      title: '超 12h 未更新',
      dataIndex: 'staleDays',
      width: 130,
      render: (value: number) => (value > 0 ? <Tag color="gold">{value}</Tag> : <Tag>0</Tag>),
    },
    {
      title: '最近更新',
      dataIndex: 'lastUpdatedAt',
      width: 180,
      render: (value: string | null) => (value ? formatDateTime(value) : '—'),
    },
  ];

  const statusRows = Object.entries(metrics.data?.orderStatus ?? {})
    .map(([status, count]) => ({ status, count }))
    .sort((left, right) => right.count - left.count);

  return (
    <div className="ktt-admin-page" data-testid="hotel-ops-page">
      <Typography.Title level={4}>住宿运营</Typography.Title>
      <Tabs
        items={[
          {
            key: 'health',
            label: '库存健康',
            children: (
              <Card size="small">
                <Space style={{ marginBottom: 12 }}>
                  <span>未来</span>
                  <InputNumber min={1} max={60} value={days} onChange={(value) => setDays(Number(value ?? 30))} />
                  <span>天</span>
                </Space>
                {problemRows.length > 0 ? (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 12 }}
                    message={problemRows.length + ' 家酒店存在缺房态 / 不可售 / 长时间未更新'}
                    description="缺房态意味着用户在这些日期查不到该酒店；超 12h 未更新说明商家没维护价格。"
                  />
                ) : (
                  <Alert type="success" showIcon style={{ marginBottom: 12 }} message="未来窗口内库存完整" />
                )}
                <Table<HealthRow>
                  rowKey="merchantId"
                  loading={health.loading}
                  columns={healthColumns}
                  dataSource={health.data?.items ?? []}
                  pagination={false}
                />
              </Card>
            ),
          },
          {
            key: 'reviews',
            label: '评价审核',
            children: (
              <Card size="small">
                <Space style={{ marginBottom: 12 }}>
                  <select
                    className="bx-select"
                    value={reviewStatus}
                    onChange={(event) => setReviewStatus(event.target.value as 'pending' | 'published' | 'hidden')}
                  >
                    <option value="pending">待审核</option>
                    <option value="published">已发布</option>
                    <option value="hidden">已隐藏</option>
                  </select>
                </Space>
                <Table<ReviewRow>
                  rowKey="reviewId"
                  loading={reviews.loading}
                  dataSource={reviews.data?.items ?? []}
                  pagination={false}
                  columns={[
                    { title: '订单', dataIndex: 'orderId', width: 240 },
                    {
                      title: '评分',
                      dataIndex: 'ratings',
                      width: 90,
                      render: (value: Record<string, number>) => String(value.overall ?? '—') + ' / 5',
                    },
                    { title: '标签', dataIndex: 'tags', render: (value: string[]) => value.join('、') || '—' },
                    { title: '文字', dataIndex: 'text', render: (value: string | null) => value ?? '—' },
                    {
                      title: '操作',
                      width: 180,
                      render: (_value, row) => (
                        <Space>
                          <Button size="small" type="primary" onClick={() => void moderate(row, 'publish')}>通过</Button>
                          <Button size="small" danger onClick={() => { setHideTarget(row); setHideReason(''); }}>隐藏</Button>
                        </Space>
                      ),
                    },
                  ]}
                />
                <Modal
                  open={hideTarget !== null}
                  title="隐藏评价"
                  onCancel={() => setHideTarget(null)}
                  onOk={() => hideTarget && void moderate(hideTarget, 'hide', hideReason)}
                  okText="确认隐藏"
                  okButtonProps={{ danger: true }}
                >
                  <Typography.Paragraph type="secondary">隐藏原因会写入审计，用于申诉与复核。</Typography.Paragraph>
                  <Input.TextArea rows={3} maxLength={200} value={hideReason} onChange={(event) => setHideReason(event.target.value)} />
                </Modal>
              </Card>
            ),
          },
          {
            key: 'funnel',
            label: '漏斗指标',
            children: (
              <Card size="small">
                <Space style={{ marginBottom: 12 }}>
                  <DatePicker
                    allowClear={false}
                    onChange={(value) => value && setFrom(value.toISOString().slice(0, 10))}
                    placeholder="开始日期"
                  />
                  <DatePicker
                    allowClear={false}
                    onChange={(value) => value && setTo(value.toISOString().slice(0, 10))}
                    placeholder="结束日期"
                  />
                  <Typography.Text type="secondary">
                    当前：{metrics.data?.from ?? from} → {metrics.data?.to ?? to}
                  </Typography.Text>
                </Space>
                <Space size="large" style={{ marginBottom: 16, flexWrap: 'wrap' }}>
                  <Statistic title="下单总数" value={metrics.data?.ordersTotal ?? 0} />
                  <Statistic title="已支付及以后" value={metrics.data?.paidOrders ?? 0} />
                  <Statistic title="已完成" value={metrics.data?.completedOrders ?? 0} />
                  <Statistic title="评价数" value={metrics.data?.reviewCount ?? 0} />
                  <Statistic title="搜索曝光" value={metrics.data?.events.candidates_presented ?? 0} />
                  <Statistic title="详情浏览" value={metrics.data?.events.hotel_detail_view ?? 0} />
                </Space>
                <Table
                  rowKey="status"
                  loading={metrics.loading}
                  dataSource={statusRows}
                  pagination={false}
                  columns={[
                    { title: '订单状态', dataIndex: 'status', render: (value: string) => STATUS_LABEL[value] ?? value },
                    { title: '数量', dataIndex: 'count', width: 120 },
                  ]}
                />
                {metrics.error ? <Typography.Paragraph type="danger">{metrics.error}</Typography.Paragraph> : null}
              </Card>
            ),
          },
        ]}
      />
    </div>
  );
}
