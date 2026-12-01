import { App, Button, Space, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { ADMIN_ANALYTICS_EVENT, track } from '../lib/analytics.ts';
import { DISPATCH_STATUS_LABEL, statusLabel } from '../lib/constants.ts';
import { formatDateTime } from '../lib/format.ts';
import { useAsync } from '../lib/use-async.ts';

interface DispatchRow {
  dispatchTaskId: string;
  shoppingOrderId: string;
  status: string;
  dueAt: string | null;
  createdAt: string;
}

interface DispatchListData {
  items: DispatchRow[];
  nextCursor: string | null;
}

export function MerchantDispatchPage() {
  const { message } = App.useApp();
  const { data, error, loading, reload } = useAsync(() => apiFetch<DispatchListData>('/merchant/dispatch-tasks'), []);

  const decide = async (row: DispatchRow, accepted: boolean) => {
    await apiFetch('/merchant/dispatch-tasks/' + row.dispatchTaskId + '/accept', {
      method: 'POST',
      headers: withIdempotency(),
      body: { accepted, ...(accepted ? {} : { reason: '商家暂无法履约' }) },
    });
    track(ADMIN_ANALYTICS_EVENT.dispatchAccepted, {
      dispatchTaskId: row.dispatchTaskId,
      businessOrderId: row.shoppingOrderId,
      accepted,
    });
    message.success(accepted ? '已接单' : '已拒单');
    reload();
  };

  const columns: TableColumnsType<DispatchRow> = [
    { title: '派单 ID', dataIndex: 'dispatchTaskId', ellipsis: true },
    { title: '代搜订单', dataIndex: 'shoppingOrderId', ellipsis: true },
    { title: '状态', dataIndex: 'status', width: 120, render: (value: string) => <Tag>{statusLabel(DISPATCH_STATUS_LABEL, value)}</Tag> },
    { title: '截止', dataIndex: 'dueAt', width: 180, render: (value: string | null) => formatDateTime(value) },
    {
      title: '操作',
      width: 180,
      render: (_value, row) => (
        <Space>
          <Button size="small" type="primary" data-testid="merchant-dispatch-accept" onClick={() => void decide(row, true)}>
            接单
          </Button>
          <Button size="small" danger data-testid="merchant-dispatch-reject" onClick={() => void decide(row, false)}>
            拒单
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <div className="ktt-admin-page" data-testid="merchant-dispatch-page">
      <Typography.Title level={4}>接单 / 派单（本商家）</Typography.Title>
      {error ? <Typography.Paragraph type="danger" data-testid="page-error">{error}</Typography.Paragraph> : null}
      <Table<DispatchRow> rowKey="dispatchTaskId" loading={loading} columns={columns} dataSource={data?.items ?? []} pagination={false} />
    </div>
  );
}
