import { Table, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';
import { useAsync } from '../lib/use-async.ts';

interface AuditRow {
  auditLogId: string;
  actorType: string;
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  createdAt: string;
}

interface AuditListData {
  items: AuditRow[];
  nextCursor: string | null;
}

const columns: TableColumnsType<AuditRow> = [
  { title: '操作者', dataIndex: 'actorId', render: (value: string | null, row) => value ?? row.actorType },
  { title: '动作', dataIndex: 'action' },
  { title: '资源类型', dataIndex: 'resourceType', width: 140 },
  { title: '资源', dataIndex: 'resourceId', ellipsis: true, render: (value: string | null) => value ?? '—' },
  { title: '时间', dataIndex: 'createdAt', width: 180, render: (value: string) => formatDateTime(value) },
];

export function AuditLogsPage() {
  const { data, error, loading } = useAsync(() => apiFetch<AuditListData>('/admin/audit-logs'), []);
  return (
    <div className="ktt-admin-page" data-testid="audit-page">
      <Typography.Title level={4}>审计日志（仅超级管理员）</Typography.Title>
      {error ? <Typography.Paragraph type="danger" data-testid="page-error">{error}</Typography.Paragraph> : null}
      <Table<AuditRow> rowKey="auditLogId" loading={loading} columns={columns} dataSource={data?.items ?? []} pagination={false} />
    </div>
  );
}
