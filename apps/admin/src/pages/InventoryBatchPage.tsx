import { useState } from 'react';
import { Alert, App, Button, Card, DatePicker, InputNumber, Select, Space, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { useAsync } from '../lib/use-async.ts';
import { formatFen } from '../lib/format.ts';

interface RoomTypeRow {
  roomTypeId: string;
  code: string;
  nameZh: string;
  status: string;
}

interface TemplateRow {
  date: string;
  isWeekend: boolean;
  totalRooms: number;
  availableRooms: number;
  priceFen: number;
}

export function InventoryBatchPage() {
  const { message } = App.useApp();
  const roomTypes = useAsync(() => apiFetch<{ items: RoomTypeRow[] }>('/merchant/hotel/room-types'), []);
  const [roomTypeId, setRoomTypeId] = useState<string>('');
  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>('');
  const [totalRooms, setTotalRooms] = useState(10);
  const [availableRooms, setAvailableRooms] = useState(10);
  const [weekdayPriceYuan, setWeekdayPriceYuan] = useState(300);
  const [weekendPriceYuan, setWeekendPriceYuan] = useState(380);
  const [rows, setRows] = useState<TemplateRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastBatchId, setLastBatchId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const body = () => ({
    roomTypeId,
    from,
    to,
    totalRooms,
    availableRooms,
    weekdayPriceFen: Math.round(weekdayPriceYuan * 100),
    weekendPriceFen: Math.round(weekendPriceYuan * 100),
  });

  const validate = (): boolean => {
    if (!roomTypeId) { setError('请选择房型'); return false; }
    if (!from || !to) { setError('请选择日期区间'); return false; }
    if (to < from) { setError('结束日期不能早于开始日期'); return false; }
    setError(null);
    return true;
  };

  const preview = async (): Promise<void> => {
    if (!validate()) return;
    setBusy(true);
    try {
      const data = await apiFetch<{ rows: TemplateRow[] }>('/merchant/hotel/inventory/batch/preview', {
        method: 'POST',
        body: body(),
      });
      setRows(data.rows);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '预览失败');
    } finally {
      setBusy(false);
    }
  };

  const apply = async (): Promise<void> => {
    if (!validate()) return;
    setBusy(true);
    try {
      const data = await apiFetch<{ batchId: string; updated: TemplateRow[] }>('/merchant/hotel/inventory/batch', {
        method: 'POST',
        headers: withIdempotency(),
        body: body(),
      });
      setRows(data.updated);
      setLastBatchId(data.batchId);
      message.success('已应用 ' + String(data.updated.length) + ' 天房态');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '应用失败');
    } finally {
      setBusy(false);
    }
  };

  const undo = async (): Promise<void> => {
    if (!lastBatchId) return;
    setBusy(true);
    try {
      await apiFetch('/merchant/hotel/inventory/batches/' + lastBatchId + '/undo', { method: 'POST' });
      setLastBatchId(null);
      message.success('已撤销最近一次批量修改');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '撤销失败');
    } finally {
      setBusy(false);
    }
  };

  const columns: TableColumnsType<TemplateRow> = [
    { title: '日期', dataIndex: 'date', width: 130 },
    {
      title: '类型',
      dataIndex: 'isWeekend',
      width: 90,
      render: (value: boolean) => (value ? <Tag color="blue">周末</Tag> : <Tag>工作日</Tag>),
    },
    { title: '总房量', dataIndex: 'totalRooms', width: 90 },
    { title: '可售', dataIndex: 'availableRooms', width: 90 },
    { title: '价格', dataIndex: 'priceFen', width: 120, render: (value: number) => formatFen(value) },
  ];

  return (
    <div className="ktt-admin-page" data-testid="inventory-batch-page">
      <Typography.Title level={4}>房态批量模板</Typography.Title>
      <Typography.Paragraph type="secondary">
        按工作日/周末批量生成未来房态与价格，单次最多 31 天；应用后可一键撤销。
      </Typography.Paragraph>
      <Card size="small">
        <Space wrap size={16} style={{ marginBottom: 12 }}>
          <Select
            placeholder="选择房型"
            style={{ width: 240 }}
            value={roomTypeId || undefined}
            onChange={(value) => setRoomTypeId(value)}
            options={(roomTypes.data?.items ?? [])
              .filter((row) => row.status === 'active')
              .map((row) => ({ value: row.roomTypeId, label: row.nameZh + '（' + row.code + '）' }))}
          />
          <DatePicker onChange={(value) => setFrom(value ? value.toISOString().slice(0, 10) : '')} placeholder="开始日期" />
          <DatePicker onChange={(value) => setTo(value ? value.toISOString().slice(0, 10) : '')} placeholder="结束日期" />
        </Space>
        <Space wrap size={16} style={{ marginBottom: 12 }}>
          <span>总房量</span>
          <InputNumber min={0} max={10000} value={totalRooms} onChange={(value) => setTotalRooms(Number(value ?? 0))} />
          <span>可售</span>
          <InputNumber min={0} max={10000} value={availableRooms} onChange={(value) => setAvailableRooms(Number(value ?? 0))} />
          <span>工作日价（元）</span>
          <InputNumber min={0} value={weekdayPriceYuan} onChange={(value) => setWeekdayPriceYuan(Number(value ?? 0))} />
          <span>周末价（元）</span>
          <InputNumber min={0} value={weekendPriceYuan} onChange={(value) => setWeekendPriceYuan(Number(value ?? 0))} />
        </Space>
        <Space style={{ marginBottom: 12 }}>
          <Button onClick={() => void preview()} loading={busy} data-testid="batch-preview">预览</Button>
          <Button type="primary" onClick={() => void apply()} loading={busy} data-testid="batch-apply">应用</Button>
          {lastBatchId ? (
            <Button danger onClick={() => void undo()} loading={busy} data-testid="batch-undo">撤销最近批次</Button>
          ) : null}
        </Space>
        {error ? <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} /> : null}
        <Table<TemplateRow> rowKey="date" columns={columns} dataSource={rows ?? []} pagination={false} size="small" />
      </Card>
    </div>
  );
}
