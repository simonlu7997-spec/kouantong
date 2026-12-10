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
  /** 商品联盟推广链接：代购商按此链接下单才可能返点。 */
  sourceUrl?: string | null;
  /** 是否已标记「按链接下单」（返点对账用）。 */
  sourceLinkUsed?: boolean;
  /** 提货码（8 位）。 */
  pickupCode?: string | null;
  /** 核销时间；null = 未核销。 */
  pickupRedeemedAt?: string | null;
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

  const copyLink = async (url: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(url);
      message.success('链接已复制');
    } catch {
      message.warning('复制失败，请长按手动复制');
    }
  };

  const redeemPickup = async (row: DispatchRow): Promise<void> => {
    await apiFetch('/merchant/shopping-orders/' + row.shoppingOrderId + '/redeem-pickup', {
      method: 'POST',
    });
    message.success('提货码已核销');
    reload();
  };

  const toggleLinkUsed = async (row: DispatchRow, used: boolean): Promise<void> => {
    await apiFetch('/merchant/shopping-orders/' + row.shoppingOrderId + '/source-link-used', {
      method: 'PATCH',
      body: { used },
    });
    message.success(used ? '已标记为按链接下单' : '已取消标记');
    reload();
  };

  const columns: TableColumnsType<DispatchRow> = [
    { title: '派单 ID', dataIndex: 'dispatchTaskId', ellipsis: true },
    { title: '代搜订单', dataIndex: 'shoppingOrderId', ellipsis: true },
    {
      title: '代购链接',
      width: 200,
      render: (_value, row) =>
        row.sourceUrl ? (
          <Space direction="vertical" size={4}>
            <Typography.Link href={row.sourceUrl} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>
              打开联盟链接
            </Typography.Link>
            <Space size={4}>
              <Button size="small" onClick={() => void copyLink(row.sourceUrl as string)}>
                复制
              </Button>
              <Button
                size="small"
                type={row.sourceLinkUsed ? 'primary' : 'default'}
                onClick={() => void toggleLinkUsed(row, !row.sourceLinkUsed)}
              >
                {row.sourceLinkUsed ? '已按链接下单' : '标记按链接下单'}
              </Button>
            </Space>
          </Space>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    {
      title: '提货码',
      width: 160,
      render: (_value, row) =>
        row.pickupCode ? (
          <Space direction="vertical" size={2}>
            <Typography.Text strong copyable>
              {row.pickupCode}
            </Typography.Text>
            {row.pickupRedeemedAt ? (
              <Tag color="green">已核销</Tag>
            ) : (
              <Button size="small" onClick={() => void redeemPickup(row)}>
                核销
              </Button>
            )}
          </Space>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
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
