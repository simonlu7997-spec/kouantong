import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Select, Space, Table, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime, formatFen } from '../lib/format.ts';

interface JdUnionOrderRow {
  orderId: string;
  skuId: string;
  skuName: string | null;
  skuNum: number;
  validCode: number | null;
  orderTime: string | null;
  finishTime: string | null;
  commissionRate: number | null;
  estimateFeeFen: number | null;
  actualFeeFen: number | null;
  syncedAt: string;
}

interface JdUnionOrderData {
  items: JdUnionOrderRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    rowCount: number;
    orderCount: number;
    estimateFeeFen: number;
    actualFeeFen: number;
  };
}

const HOUR_OPTIONS = [
  { value: 1, label: '最近 1 小时' },
  { value: 6, label: '最近 6 小时' },
  { value: 24, label: '最近 24 小时' },
  { value: 60, label: '最近 60 小时' },
];

const VALID_CODE_LABEL: Record<number, string> = {
  15: '待付款',
  16: '已付款',
  17: '已完成',
  18: '已取消',
};

export function JdUnionReconciliationPage() {
  const { message } = App.useApp();
  const [hours, setHours] = useState(24);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [data, setData] = useState<JdUnionOrderData | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const to = new Date();
      const from = new Date(to.getTime() - hours * 60 * 60 * 1000);
      const result = await apiFetch<JdUnionOrderData>(
        '/admin/jd-union/orders?from=' + encodeURIComponent(from.toISOString()) +
          '&to=' + encodeURIComponent(to.toISOString()) + '&page=1&pageSize=50',
      );
      setData(result);
    } catch (error) {
      message.error('加载失败：' + String((error as Error).message));
    } finally {
      setLoading(false);
    }
  }, [hours, message]);

  useEffect(() => {
    void load();
  }, [load]);

  const sync = useCallback(async () => {
    setSyncing(true);
    try {
      const result = await apiFetch<{ minutes: number; windows: number; fetched: number; upserted: number }>(
        '/admin/jd-union/orders/sync',
        { method: 'POST', body: { minutes: 60 } },
      );
      message.success(
        '同步完成：抓取 ' + result.fetched + ' 行，写入 ' + result.upserted + ' 行（' + result.windows + ' 个窗口）',
      );
      await load();
    } catch (error) {
      message.error('同步失败：' + String((error as Error).message));
    } finally {
      setSyncing(false);
    }
  }, [load, message]);

  const columns: TableColumnsType<JdUnionOrderRow> = [
    { title: '订单号', dataIndex: 'orderId', width: 190 },
    { title: 'SKU', dataIndex: 'skuId', width: 130 },
    {
      title: '商品',
      dataIndex: 'skuName',
      ellipsis: true,
      render: (value: string | null) => value ?? '—',
    },
    { title: '数量', dataIndex: 'skuNum', width: 70 },
    {
      title: '订单时间',
      dataIndex: 'orderTime',
      width: 165,
      render: (value: string | null) => formatDateTime(value),
    },
    {
      title: '状态',
      dataIndex: 'validCode',
      width: 90,
      render: (value: number | null) => (value === null ? '—' : VALID_CODE_LABEL[value] ?? String(value)),
    },
    {
      title: '预估佣金',
      dataIndex: 'estimateFeeFen',
      width: 110,
      align: 'right',
      render: (value: number | null) => formatFen(value),
    },
    {
      title: '实际佣金',
      dataIndex: 'actualFeeFen',
      width: 110,
      align: 'right',
      render: (value: number | null) => formatFen(value),
    },
    {
      title: '同步时间',
      dataIndex: 'syncedAt',
      width: 165,
      render: (value: string) => formatDateTime(value),
    },
  ];

  return (
    <div className="page">
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        京东返点对账
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
        数据来源 <code>jd.union.open.order.row.query</code>：官方单次查询窗口 ≤ 1 小时，同步时按 55 分钟切窗。
        金额单位已换算为元。
      </Typography.Paragraph>

      <Space style={{ marginBottom: 12 }} wrap>
        <Select
          style={{ width: 150 }}
          value={hours}
          options={HOUR_OPTIONS}
          onChange={(value) => setHours(value)}
        />
        <Button onClick={() => void load()} loading={loading}>
          刷新
        </Button>
        <Button type="primary" onClick={() => void sync()} loading={syncing}>
          同步最近 1 小时
        </Button>
      </Space>

      <Space style={{ marginBottom: 12 }} size={24} wrap>
        <Card size="small">
          <div className="meta-9">订单数</div>
          <div style={{ fontSize: 20 }}>{data?.summary.orderCount ?? 0}</div>
        </Card>
        <Card size="small">
          <div className="meta-9">明细行数</div>
          <div style={{ fontSize: 20 }}>{data?.summary.rowCount ?? 0}</div>
        </Card>
        <Card size="small">
          <div className="meta-9">预估佣金</div>
          <div style={{ fontSize: 20 }}>{formatFen(data?.summary.estimateFeeFen ?? 0)}</div>
        </Card>
        <Card size="small">
          <div className="meta-9">实际佣金</div>
          <div style={{ fontSize: 20 }}>{formatFen(data?.summary.actualFeeFen ?? 0)}</div>
        </Card>
      </Space>

      <Table<JdUnionOrderRow>
        rowKey={(row) => row.orderId + ':' + row.skuId}
        size="small"
        loading={loading}
        columns={columns}
        dataSource={data?.items ?? []}
        pagination={false}
        scroll={{ x: 1180 }}
      />
    </div>
  );
}
