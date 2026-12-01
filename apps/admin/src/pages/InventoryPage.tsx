import { useMemo, useState } from 'react';
import {
  App,
  Button,
  Card,
  DatePicker,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Result,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { enumerateDates, todayIso } from '../lib/dates.ts';
import { useAsync } from '../lib/use-async.ts';
import { useMerchantCategory } from '../lib/merchant-category.ts';
import { useSession } from '../app/session.tsx';

interface RoomType {
  roomTypeId: string;
  code: string;
  name: string;
  basePriceFen: number;
}

interface ManagedRoomType {
  roomTypeId: string;
  code: string;
  nameZh: string;
  capacity: number;
  bedType: string | null;
  bedCount: number | null;
  basePriceFen: number;
  depositFen: number;
  status: string;
}

interface InventoryRow {
  date: string;
  totalRooms: number;
  availableRooms: number;
  heldRooms: number;
  priceFen: number;
  version: number;
}

interface InventoryUpdateData {
  updated: InventoryRow[];
}

const yuan = (fen: number): string => (fen / 100).toFixed(2);

export function InventoryPage() {
  const { user } = useSession();
  // A 项：房型/房态是住宿专属能力；类别未知（null）时不做门控，保持旧行为。
  const merchantCategory = useMerchantCategory(user);
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [roomForm] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<InventoryRow[] | null>(null);
  const [from, setFrom] = useState(todayIso());
  const [to, setTo] = useState(todayIso());
  const [selectedRoomTypeId, setSelectedRoomTypeId] = useState<string | null>(null);
  const [roomModalOpen, setRoomModalOpen] = useState(false);

  // 平台管理员（未绑定商家）需要先选酒店；商家账号直接用自己绑定的 merchantId。
  const boundMerchantId = user?.merchantId ?? null;
  const [pickedMerchantId, setPickedMerchantId] = useState<string | null>(null);
  const [hotelKeyword, setHotelKeyword] = useState('');
  const merchantId = boundMerchantId ?? pickedMerchantId;

  const hotels = useAsync(
    () =>
      boundMerchantId
        ? Promise.resolve({ items: [] as Array<{ merchantId: string; displayName: string }> })
        : apiFetch<{ items: Array<{ merchantId: string; displayName: string }> }>(
            '/admin/merchants?' +
              new URLSearchParams({
                category: 'hotel',
                pageSize: '50',
                ...(hotelKeyword.trim() ? { query: hotelKeyword.trim() } : {}),
              }).toString(),
          ),
    [boundMerchantId, hotelKeyword],
  );

  // 公开详情接口带 hotelRoomTypes（房态下拉用）；商家自助接口带状态（房型管理用）。
  const roomTypes = useAsync(
    () =>
      merchantId
        ? apiFetch<{ hotelRoomTypes?: RoomType[] }>('/merchants/' + merchantId + '?locale=zh-CN')
        : Promise.resolve({ hotelRoomTypes: [] as RoomType[] }),
    [merchantId],
  );

  const managedRoomTypes = useAsync(
    () =>
      merchantId
        ? apiFetch<{ items: ManagedRoomType[] }>('/merchant/hotel/room-types')
        : Promise.resolve({ items: [] as ManagedRoomType[] }),
    [merchantId],
  );

  const headers = useMemo(() => withIdempotency(), []);
  const options = (roomTypes.data?.hotelRoomTypes ?? []).map((room) => ({
    value: room.roomTypeId,
    label: room.name + '（' + room.code + '）',
  }));

  // 现有房态：选房型 + 日期范围后主动查询。只读。
  const inventory = useAsync(
    () => {
      if (!merchantId || !selectedRoomTypeId || !from || !to) {
        return Promise.resolve({ items: [] as InventoryRow[] });
      }
      return apiFetch<{ items: InventoryRow[] }>(
        '/merchant/hotel/inventory?' +
          new URLSearchParams({ roomTypeId: selectedRoomTypeId, from, to }).toString(),
      );
    },
    [merchantId, selectedRoomTypeId, from, to],
  );

  const reloadAll = (): void => {
    roomTypes.reload();
    managedRoomTypes.reload();
    inventory.reload();
  };

  const submit = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const dates = enumerateDates(from, to);
      const data = await apiFetch<InventoryUpdateData>('/merchant/hotel/inventory', {
        method: 'PUT',
        headers,
        body: {
          roomTypeId: values.roomTypeId,
          dates: dates.map((date) => ({
            date,
            totalRooms: Number(values.totalRooms),
            availableRooms: Number(values.availableRooms),
            priceFen: Math.round(Number(values.priceYuan) * 100),
          })),
        },
      });
      setResult(data.updated);
      setSelectedRoomTypeId(String(values.roomTypeId));
      message.success('已更新 ' + String(data.updated.length) + ' 天房态');
      inventory.reload();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '更新失败');
    } finally {
      setSubmitting(false);
    }
  };

  const submitRoomType = async () => {
    const values = await roomForm.validateFields();
    try {
      await apiFetch('/merchant/hotel/room-types', {
        method: 'POST',
        headers: withIdempotency(),
        body: {
          code: String(values.code).trim(),
          nameZh: String(values.nameZh).trim(),
          capacity: Number(values.capacity),
          bedType: values.bedType ? String(values.bedType) : null,
          bedCount: values.bedCount === undefined || values.bedCount === null ? null : Number(values.bedCount),
          basePriceFen: Math.round(Number(values.basePriceYuan) * 100),
          depositFen: Math.round(Number(values.depositYuan ?? 0) * 100),
          translations: [],
        },
      });
      message.success('房型已创建');
      setRoomModalOpen(false);
      roomForm.resetFields();
      reloadAll();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '创建失败');
    }
  };

  const archiveRoomType = async (roomTypeId: string) => {
    try {
      await apiFetch('/merchant/hotel/room-types/' + roomTypeId, { method: 'DELETE' });
      message.success('房型已停用');
      reloadAll();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '停用失败');
    }
  };

  const inventoryColumns: TableColumnsType<InventoryRow> = [
    { title: '日期', dataIndex: 'date', width: 120 },
    { title: '总房量', dataIndex: 'totalRooms', width: 90 },
    { title: '可售', dataIndex: 'availableRooms', width: 90 },
    { title: '占用', dataIndex: 'heldRooms', width: 90 },
    { title: '价格（元）', dataIndex: 'priceFen', width: 110, render: (value: number) => yuan(value) },
  ];

  const roomTypeColumns: TableColumnsType<ManagedRoomType> = [
    { title: '编码', dataIndex: 'code', width: 130 },
    { title: '名称', dataIndex: 'nameZh' },
    { title: '容量', dataIndex: 'capacity', width: 70 },
    { title: '床型', dataIndex: 'bedType', width: 100, render: (value: string | null) => value ?? '—' },
    {
      title: '床位数',
      dataIndex: 'bedCount',
      width: 90,
      render: (value: number | null) => (value === null ? '未录入' : String(value)),
    },
    { title: '基准价（元）', dataIndex: 'basePriceFen', width: 120, render: (value: number) => yuan(value) },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value: string) => (value === 'active' ? <Tag color="green">在售</Tag> : <Tag>已停用</Tag>),
    },
    {
      title: '操作',
      width: 100,
      render: (_, row) =>
        row.status === 'active' ? (
          <Popconfirm title="停用该房型？" description="停用后房态维护不再可选，历史订单不受影响。" onConfirm={() => void archiveRoomType(row.roomTypeId)} okText="停用" cancelText="取消">
            <Button size="small" danger type="link">
              停用
            </Button>
          </Popconfirm>
        ) : (
          <span style={{ color: '#999' }}>—</span>
        ),
    },
  ];

  // 门控放在所有 hooks 之后、主渲染之前（不违反 rules of hooks）。
  if (merchantCategory !== null && merchantCategory !== 'hotel') {
    return (
      <div className="ktt-admin-page" data-testid="inventory-page">
        <Typography.Title level={4}>房态维护</Typography.Title>
        <Result
          status="info"
          title="房态维护仅适用于住宿商家"
          subTitle={
            '当前商家分类为「' +
            merchantCategory +
            '」，没有房型/房态概念。餐饮与休闲商家请在「商家资料 → 服务项」里维护菜单项与休闲服务。'
          }
        />
      </div>
    );
  }

  return (
    <div className="ktt-admin-page" data-testid="inventory-page">
      <Typography.Title level={4}>房态维护</Typography.Title>

      <Card title="查询现有房态" style={{ maxWidth: 860 }} data-testid="inventory-query">
        <Space wrap style={{ marginBottom: 12 }}>
          {boundMerchantId ? null : (
            <Select
              data-testid="inventory-merchant"
              // a11y：antd Select 的可见文本只是 placeholder，不算可访问名，必须显式给 aria-label。
              aria-label="选择酒店"
              style={{ width: 240 }}
              showSearch
              filterOption={false}
              onSearch={setHotelKeyword}
              placeholder="搜索或选择酒店"
              loading={hotels.loading}
              value={pickedMerchantId ?? undefined}
              onChange={(value: string) => {
                setPickedMerchantId(value);
                setSelectedRoomTypeId(null);
                form.setFieldValue('roomTypeId', undefined);
              }}
              options={(hotels.data?.items ?? []).map((hotel) => ({ value: hotel.merchantId, label: hotel.displayName }))}
            />
          )}
          <Select
            data-testid="inventory-room-type"
            // a11y：同上——房型下拉必须有可访问名（axe label / critical）。
            aria-label="选择房型"
            style={{ width: 240 }}
            value={selectedRoomTypeId ?? undefined}
            onChange={(value: string) => {
              setSelectedRoomTypeId(value);
              form.setFieldValue('roomTypeId', value);
            }}
            options={options}
            placeholder={merchantId ? (options.length === 0 ? '该酒店暂无房型' : '选择房型') : '请先选择酒店'}
            disabled={!merchantId || options.length === 0}
            notFoundContent={merchantId ? '该酒店暂无房型' : '请先选择酒店'}
          />
          <DatePicker
            data-testid="inventory-query-from"
            style={{ width: 150 }}
            placeholder="起始日期"
            onChange={(_, value) => setFrom(String(value))}
          />
          <DatePicker
            data-testid="inventory-query-to"
            style={{ width: 150 }}
            placeholder="结束日期"
            onChange={(_, value) => setTo(String(value))}
          />
          <Button onClick={() => inventory.reload()} loading={inventory.loading} data-testid="inventory-query-button">
            查询
          </Button>
        </Space>
        <Table<InventoryRow>
          rowKey="date"
          size="small"
          loading={inventory.loading}
          columns={inventoryColumns}
          dataSource={inventory.data?.items ?? []}
          pagination={{ pageSize: 10 }}
          locale={{ emptyText: selectedRoomTypeId ? '所选日期范围内暂无房态记录' : '请选择房型与日期后查询' }}
        />
      </Card>

      <Card title="批量设置房态" style={{ maxWidth: 860, marginTop: 16 }}>
        <Form form={form} layout="vertical">
          <Form.Item label="房型" name="roomTypeId" rules={[{ required: true, message: '请选择房型' }]}>
            <Select
              data-testid="inventory-form-room-type"
              options={options}
              placeholder={merchantId ? (options.length === 0 ? '该酒店暂无房型' : '选择房型') : '请先选择酒店'}
              disabled={!merchantId || options.length === 0}
              onChange={(value: string) => setSelectedRoomTypeId(value)}
            />
          </Form.Item>
          <Form.Item label="总房量" name="totalRooms" rules={[{ required: true, message: '请输入总房量' }]}>
            <InputNumber data-testid="inventory-total" min={0} max={9999} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label="可售房量" name="availableRooms" rules={[{ required: true, message: '请输入可售房量' }]}>
            <InputNumber data-testid="inventory-available" min={0} max={9999} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label="价格（元/晚）" name="priceYuan" rules={[{ required: true, message: '请输入价格' }]}>
            <InputNumber data-testid="inventory-price" min={0} step={0.01} style={{ width: '100%' }} />
          </Form.Item>
          <Button type="primary" data-testid="inventory-submit" loading={submitting} onClick={() => void submit()}>
            批量更新（{from} 至 {to}，最多 31 天）
          </Button>
        </Form>
      </Card>

      {result ? (
        <Card title="更新结果" style={{ marginTop: 16 }} data-testid="inventory-result">
          <Typography.Paragraph>
            共 {result.length} 天，首日 {result[0]?.date}：总房量 {result[0]?.totalRooms}，可售 {result[0]?.availableRooms}，占用{' '}
            {result[0]?.heldRooms}
          </Typography.Paragraph>
        </Card>
      ) : null}

      <Card
        title="房型管理"
        style={{ maxWidth: 860, marginTop: 16 }}
        data-testid="room-type-management"
        extra={
          <Button type="primary" data-testid="room-type-create" onClick={() => setRoomModalOpen(true)}>
            新建房型
          </Button>
        }
      >
        <Typography.Paragraph type="secondary">
          房态维护的可选房型来自这里。服务项（Offering）是菜单/附加服务，不是房型，两者互不影响。
        </Typography.Paragraph>
        <Table<ManagedRoomType>
          rowKey="roomTypeId"
          size="small"
          loading={managedRoomTypes.loading}
          columns={roomTypeColumns}
          dataSource={managedRoomTypes.data?.items ?? []}
          pagination={false}
        />
      </Card>

      <Modal
        title="新建房型"
        open={roomModalOpen}
        onOk={() => void submitRoomType()}
        onCancel={() => setRoomModalOpen(false)}
        okText="创建"
        destroyOnClose
      >
        <Form form={roomForm} layout="vertical">
          <Form.Item label="编码" name="code" rules={[{ required: true, message: '请输入编码' }, { pattern: /^[A-Za-z0-9_-]+$/, message: '只能包含字母、数字、下划线与短横线' }]}>
            <Input data-testid="room-type-code" placeholder="例如 STD-KING" />
          </Form.Item>
          <Form.Item label="名称" name="nameZh" rules={[{ required: true, message: '请输入名称' }]}>
            <Input data-testid="room-type-name" placeholder="例如 标准大床房" />
          </Form.Item>
          <Form.Item label="可住人数" name="capacity" rules={[{ required: true, message: '请输入可住人数' }]}>
            <InputNumber min={1} max={20} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label="床型" name="bedType">
            <Input placeholder="例如 1.8m 大床" />
          </Form.Item>
          <Form.Item
            label="床位数"
            name="bedCount"
            extra="「三床房」这类检索依赖该字段；留空表示未录入，系统不会推断。"
          >
            <InputNumber min={1} max={8} style={{ width: '100%' }} placeholder="例如 3" />
          </Form.Item>
          <Form.Item label="基准价（元/晚）" name="basePriceYuan" rules={[{ required: true, message: '请输入基准价' }]}>
            <InputNumber min={0} step={0.01} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label="押金（元）" name="depositYuan">
            <InputNumber min={0} step={0.01} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
