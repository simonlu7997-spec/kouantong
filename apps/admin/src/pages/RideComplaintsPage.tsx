/**
 * @ktt/admin / pages / RideComplaintsPage —— 出行投诉工单（ARCH_SPEC v1.0.20 §7.10）。
 *
 * 乘客与司机均可提交；运营在此流转状态并记录结论，处理人取自当前登录员工。
 */
import { useCallback, useEffect, useState } from 'react';
import { App as AntdApp, Button, Input, Select, Table, Typography, message } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';

type ComplaintStatus = 'open' | 'handling' | 'resolved' | 'rejected';

interface RideComplaintRow {
  complaintId: string;
  rideRequestId: string;
  reporterType: 'visitor' | 'vehicle';
  category: string;
  detail: string;
  status: ComplaintStatus;
  handledBy: string | null;
  handledAt: string | null;
  resolution: string | null;
  createdAt: string;
}

interface RideComplaintListData {
  items: RideComplaintRow[];
  nextCursor: string | null;
}

export function RideComplaintsPage() {
  // antd v5：静态 Modal.confirm 不接入 <App> 上下文，弹窗可能不渲染；改用 hook 实例。
  const { modal } = AntdApp.useApp();
  const [rows, setRows] = useState<RideComplaintRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchPage = useCallback(async (next: string | null): Promise<void> => {
    const suffix = next ? '?cursor=' + encodeURIComponent(next) : '';
    const data = await apiFetch<RideComplaintListData>('/admin/ride-complaints' + suffix);
    setRows((previous) => (next === null ? data.items : [...previous, ...data.items]));
    setCursor(data.nextCursor);
  }, []);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      await fetchPage(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [fetchPage]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async (): Promise<void> => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      await fetchPage(cursor);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '加载失败');
    } finally {
      setLoadingMore(false);
    }
  };

  const patch = async (complaintId: string, body: Record<string, unknown>): Promise<void> => {
    try {
      await apiFetch('/admin/ride-complaints/' + complaintId, { method: 'PATCH', body });
      message.success('已更新');
      await load();
    } catch (caught) {
      message.error(caught instanceof Error ? caught.message : '更新失败');
    }
  };

  /** 状态流转必须二次确认；标「已解决」前必须已有处理结论，避免空结论闭环。 */
  const confirmStatus = (row: RideComplaintRow, next: ComplaintStatus): void => {
    if (next === 'resolved' && (row.resolution ?? '').trim().length === 0) {
      message.error('请先填写处理结论，再标记为已解决');
      return;
    }
    const label = { open: '待处理', handling: '处理中', resolved: '已解决', rejected: '已驳回' }[next];
    modal.confirm({
      title: '确认变更工单状态？',
      content: '工单将改为「' + label + '」。',
      okText: '确认变更',
      cancelText: '取消',
      onOk: () => patch(row.complaintId, { status: next }),
    });
  };

  const columns: TableColumnsType<RideComplaintRow> = [
    {
      title: '来源',
      dataIndex: 'reporterType',
      width: 90,
      render: (value: string) => (value === 'visitor' ? '乘客' : '司机'),
    },
    { title: '类别', dataIndex: 'category', width: 120 },
    { title: '详情', dataIndex: 'detail', ellipsis: true },
    {
      title: '状态',
      dataIndex: 'status',
      width: 140,
      render: (value: ComplaintStatus, row) => (
        <Select<ComplaintStatus>
          size="small"
          value={value}
          style={{ width: 120 }}
          onChange={(next) => confirmStatus(row, next)}
          options={[
            { value: 'open', label: '待处理' },
            { value: 'handling', label: '处理中' },
            { value: 'resolved', label: '已解决' },
            { value: 'rejected', label: '已驳回' },
          ]}
        />
      ),
    },
    {
      title: '处理结论',
      dataIndex: 'resolution',
      width: 260,
      render: (value: string | null, row) => (
        <Input.Search
          key={row.complaintId + ':' + (value ?? '')}
          size="small"
          defaultValue={value ?? ''}
          placeholder="填写处理结论后回车"
          enterButton="保存"
          onSearch={(next) => void patch(row.complaintId, { resolution: next })}
        />
      ),
    },
    { title: '提交时间', dataIndex: 'createdAt', width: 170, render: (value: string) => formatDateTime(value) },
  ];

  return (
    <div className="ktt-admin-page" data-testid="ride-complaints-page">
      <Typography.Title level={4}>出行投诉工单</Typography.Title>
      <Typography.Paragraph type="secondary">
        处理投诉仅做记录与流转，不自动赔付；涉及资金仍走既有支付与退款流程。
      </Typography.Paragraph>
      {error ? (
        <Typography.Paragraph type="danger" data-testid="page-error">
          {error}
        </Typography.Paragraph>
      ) : null}
      <Table<RideComplaintRow>
        rowKey="complaintId"
        loading={loading}
        columns={columns}
        dataSource={rows}
        pagination={false}
      />
      {cursor ? (
        <div style={{ marginTop: 12 }}>
          <Button onClick={() => void loadMore()} loading={loadingMore} data-testid="ride-complaint-load-more">
            加载更多
          </Button>
        </div>
      ) : null}
    </div>
  );
}
