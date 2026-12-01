import { useState } from 'react';
import { App, Button, Form, Input, Modal, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { DISPATCH_STATUS_LABEL, statusLabel } from '../lib/constants.ts';
import { formatDateTime } from '../lib/format.ts';
import { useAsync } from '../lib/use-async.ts';

interface DispatchRow {
  dispatchTaskId: string;
  shoppingOrderId: string;
  status: string;
  assignedMerchantId: string | null;
  dueAt: string | null;
  createdAt: string;
}

interface DispatchListData {
  items: DispatchRow[];
  nextCursor: string | null;
}

export function DispatchPage() {
  const { message } = App.useApp();
  const [assignFor, setAssignFor] = useState<DispatchRow | null>(null);
  const [form] = Form.useForm();

  const { data, error, loading, reload } = useAsync(() => apiFetch<DispatchListData>('/admin/dispatch-tasks'), []);

  const submitAssign = async () => {
    if (!assignFor) return;
    const values = await form.validateFields();
    await apiFetch('/admin/dispatch-tasks/' + assignFor.dispatchTaskId + '/assign', {
      method: 'POST',
      headers: withIdempotency(),
      body: {
        merchantId: values.merchantId,
        staffUserId: values.staffUserId || undefined,
        dueAt: values.dueAt,
      },
    });
    message.success('已指派');
    setAssignFor(null);
    form.resetFields();
    reload();
  };

  const columns: TableColumnsType<DispatchRow> = [
    { title: '派单 ID', dataIndex: 'dispatchTaskId', ellipsis: true },
    { title: '代搜订单', dataIndex: 'shoppingOrderId', ellipsis: true },
    { title: '状态', dataIndex: 'status', width: 120, render: (value: string) => <Tag>{statusLabel(DISPATCH_STATUS_LABEL, value)}</Tag> },
    { title: '指派商家', dataIndex: 'assignedMerchantId', render: (value: string | null) => value ?? '—' },
    { title: '截止', dataIndex: 'dueAt', width: 180, render: (value: string | null) => formatDateTime(value) },
    {
      title: '操作',
      width: 120,
      render: (_value, row) => (
        <Button size="small" type="primary" data-testid="dispatch-assign" onClick={() => setAssignFor(row)}>
          派给商家
        </Button>
      ),
    },
  ];

  return (
    <div className="ktt-admin-page" data-testid="dispatch-page">
      <Typography.Title level={4}>代搜派单</Typography.Title>
      {error ? <Typography.Paragraph type="danger" data-testid="page-error">{error}</Typography.Paragraph> : null}
      <Table<DispatchRow> rowKey="dispatchTaskId" loading={loading} columns={columns} dataSource={data?.items ?? []} pagination={false} />

      <Modal title="指派履约商家" open={assignFor !== null} onOk={() => void submitAssign()} onCancel={() => setAssignFor(null)} okText="指派" destroyOnClose>
        <Form form={form} layout="vertical">
          <Form.Item label="商家 ID" name="merchantId" rules={[{ required: true, message: '请输入商家 UUID' }]}>
            <Input data-testid="assign-merchant-id" placeholder="履约商家 UUID" />
          </Form.Item>
          <Form.Item label="指定员工（可选）" name="staffUserId">
            <Input />
          </Form.Item>
          <Form.Item label="截止时间（ISO 8601）" name="dueAt" rules={[{ required: true, message: '请输入 ISO 时间' }]}>
            <Input data-testid="assign-due-at" placeholder="2026-10-10T12:00:00.000Z" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
