/**
 * @ktt/admin / pages / VisitorsPage —— 访客会员（对应 H5「我的」页的账号与订单数据）
 *
 * 只读：展示游客基础信息、语言偏好、住宿/代搜订单数量与最后活跃时间。
 * 不展示手机号明文、身份哈希或任何凭据。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Input, Table, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';

interface VisitorRow {
  visitorId: string;
  locale: string;
  createdAt: string;
  lastSeenAt: string;
  hotelOrders: number;
  shoppingOrders: number;
}

interface VisitorListData {
  items: VisitorRow[];
  nextCursor: string | null;
}

export function VisitorsPage() {
  const [rows, setRows] = useState<VisitorRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');

  const fetchPage = useCallback(async (next: string | null, q: string): Promise<void> => {
    const params = new URLSearchParams();
    if (next) params.set('cursor', next);
    if (q) params.set('q', q);
    const suffix = params.toString() ? '?' + params.toString() : '';
    const data = await apiFetch<VisitorListData>('/admin/visitors' + suffix);
    setRows((previous) => (next === null ? data.items : [...previous, ...data.items]));
    setCursor(data.nextCursor);
  }, []);

  const load = useCallback(
    async (q = ''): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        await fetchPage(null, q);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : '加载失败');
      } finally {
        setLoading(false);
      }
    },
    [fetchPage],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const columns: TableColumnsType<VisitorRow> = [
    {
      title: '访客 ID',
      dataIndex: 'visitorId',
      render: (value: string) => <Typography.Text code>{value.slice(0, 8)}</Typography.Text>,
    },
    { title: '语言', dataIndex: 'locale', width: 110 },
    { title: '住宿订单', dataIndex: 'hotelOrders', width: 100 },
    { title: '代搜订单', dataIndex: 'shoppingOrders', width: 100 },
    { title: '注册时间', dataIndex: 'createdAt', width: 180, render: (value: string) => formatDateTime(value) },
    { title: '最后活跃', dataIndex: 'lastSeenAt', width: 180, render: (value: string) => formatDateTime(value) },
  ];

  return (
    <div>
      <Typography.Title level={4}>访客会员</Typography.Title>
      <Typography.Paragraph type="secondary">
        H5「我的」页的数据源：游客账号、语言偏好与订单数量。手机号等敏感字段按规范脱敏，不以明文展示。
      </Typography.Paragraph>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        <Input
          allowClear
          placeholder="按访客 ID 精确查询（UUID）"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          style={{ maxWidth: 360 }}
        />
        <Button type="primary" onClick={() => void load(keyword.trim())}>
          查询
        </Button>
        <Button onClick={() => { setKeyword(''); void load(''); }}>重置</Button>
      </div>
      {error ? <Typography.Paragraph type="danger">{error}</Typography.Paragraph> : null}
      <Table<VisitorRow>
        rowKey="visitorId"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        pagination={false}
        scroll={{ x: 900 }}
      />
      {cursor ? (
        <div style={{ marginTop: 16, textAlign: 'center' }}>
          <Button
            loading={loadingMore}
            onClick={() => {
              setLoadingMore(true);
              void fetchPage(cursor, keyword.trim()).finally(() => setLoadingMore(false));
            }}
          >
            加载更多
          </Button>
        </div>
      ) : null}
    </div>
  );
}
