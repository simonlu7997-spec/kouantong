import { useMemo, useState } from 'react';
import {
  App,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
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

interface RatePlanTranslation {
  locale: string;
  name: string;
  cancellationSummary: string | null;
}

interface RatePlanRow {
  ratePlanId: string;
  roomTypeId: string;
  code: string;
  status: string;
  mealType: string;
  breakfastCount: number;
  cancellationPolicyCode: string;
  paymentMode: string;
  priceAdjustmentFen: number;
  minNights: number;
  maxNights: number | null;
  translations: RatePlanTranslation[];
}

interface RatePlanListData {
  items: RatePlanRow[];
}

const CANCEL_LABEL: Record<string, string> = {
  non_refundable: '不可取消',
  free_before_18_local_day_before: '前一天 18:00 前免费取消',
  manual_review: '人工确认',
};
const PAY_LABEL: Record<string, string> = { online_split: '在线支付', pay_at_hotel: '到店现付' };

export function RatePlansPage() {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [roomTypeFilter, setRoomTypeFilter] = useState<string>('');
  const [modalOpen, setModalOpen] = useState(false);
  const [priceOpen, setPriceOpen] = useState(false);
  const [pricePlan, setPricePlan] = useState<RatePlanRow | null>(null);
  const [priceFrom, setPriceFrom] = useState('');
  const [priceTo, setPriceTo] = useState('');
  const [priceAdjustYuan, setPriceAdjustYuan] = useState(0);
  const [priceClosed, setPriceClosed] = useState(false);
  const [editing, setEditing] = useState<RatePlanRow | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const roomTypes = useAsync(() => apiFetch<{ items: RoomTypeRow[] }>('/merchant/hotel/room-types'), []);
  const plans = useAsync(
    () =>
      apiFetch<RatePlanListData>(
        '/merchant/hotel/rate-plans' + (roomTypeFilter ? '?roomTypeId=' + roomTypeFilter : ''),
      ),
    [roomTypeFilter],
  );

  const roomNameOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const room of roomTypes.data?.items ?? []) map.set(room.roomTypeId, room.nameZh + '（' + room.code + '）');
    return map;
  }, [roomTypes.data]);

  const openCreate = (): void => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      mealType: 'none',
      breakfastCount: 0,
      cancellationPolicyCode: 'manual_review',
      paymentMode: 'online_split',
      priceAdjustmentFen: 0,
      minNights: 1,
      nameZh: '标准价',
      nameRu: '',
      nameKk: '',
    });
    setModalOpen(true);
  };

  const openEdit = (row: RatePlanRow): void => {
    setEditing(row);
    const zh = row.translations.find((item) => item.locale === 'zh-CN');
    const ru = row.translations.find((item) => item.locale === 'ru-RU');
    const kk = row.translations.find((item) => item.locale === 'kk-KZ');
    form.setFieldsValue({
      roomTypeId: row.roomTypeId,
      code: row.code,
      mealType: row.mealType,
      breakfastCount: row.breakfastCount,
      cancellationPolicyCode: row.cancellationPolicyCode,
      paymentMode: row.paymentMode,
      priceAdjustmentFen: row.priceAdjustmentFen,
      minNights: row.minNights,
      maxNights: row.maxNights ?? undefined,
      nameZh: zh?.name ?? '',
      nameRu: ru?.name ?? '',
      nameKk: kk?.name ?? '',
    });
    setModalOpen(true);
  };

  const submit = async (): Promise<void> => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const translations = [
        { locale: 'zh-CN', name: values.nameZh, cancellationSummary: null },
        ...(values.nameRu ? [{ locale: 'ru-RU', name: values.nameRu, cancellationSummary: null }] : []),
        ...(values.nameKk ? [{ locale: 'kk-KZ', name: values.nameKk, cancellationSummary: null }] : []),
      ];
      const body = {
        mealType: values.mealType,
        breakfastCount: Number(values.breakfastCount ?? 0),
        cancellationPolicyCode: values.cancellationPolicyCode,
        paymentMode: values.paymentMode,
        priceAdjustmentFen: Number(values.priceAdjustmentFen ?? 0),
        minNights: Number(values.minNights ?? 1),
        maxNights: values.maxNights ? Number(values.maxNights) : null,
        translations,
      };
      if (editing) {
        await apiFetch('/merchant/hotel/rate-plans/' + editing.ratePlanId, {
          method: 'PATCH',
          headers: withIdempotency(),
          body,
        });
        message.success('价格方案已更新');
      } else {
        await apiFetch('/merchant/hotel/rate-plans', {
          method: 'POST',
          headers: withIdempotency(),
          body: { roomTypeId: values.roomTypeId, code: values.code, ...body },
        });
        message.success('价格方案已创建');
      }
      setModalOpen(false);
      plans.reload();
    } catch (cause) {
      message.error((cause as Error)?.message ?? '保存失败');
    } finally {
      setSubmitting(false);
    }
  };

  /** 枚举区间日期（含两端），与后端 ≤31 天限制一致。 */
  const enumerateDates = (from: string, to: string): string[] => {
    if (!from || !to || to < from) return [];
    const start = new Date(from + 'T00:00:00Z');
    const end = new Date(to + 'T00:00:00Z');
    const days = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
    if (days < 1 || days > 31) return [];
    return Array.from({ length: days }, (_value, index) =>
      new Date(start.getTime() + index * 86400000).toISOString().slice(0, 10),
    );
  };

  const savePrices = async (): Promise<void> => {
    if (!pricePlan) return;
    const dates = enumerateDates(priceFrom, priceTo);
    if (dates.length === 0) {
      message.error('请选择有效区间（≤31 天）');
      return;
    }
    try {
      await apiFetch('/merchant/hotel/rate-plans/' + pricePlan.ratePlanId + '/prices', {
        method: 'PUT',
        headers: withIdempotency(),
        body: {
          rows: dates.map((date) => ({
            date,
            adjustmentFen: Math.round(priceAdjustYuan * 100),
            closed: priceClosed,
          })),
        },
      });
      message.success('已更新 ' + String(dates.length) + ' 天方案价格');
      setPriceOpen(false);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '保存失败');
    }
  };

  const archive = async (row: RatePlanRow): Promise<void> => {
    try {
      await apiFetch('/merchant/hotel/rate-plans/' + row.ratePlanId, { method: 'DELETE' });
      message.success('已归档');
      plans.reload();
    } catch (cause) {
      message.error((cause as Error)?.message ?? '归档失败');
    }
  };

  const columns: TableColumnsType<RatePlanRow> = [
    {
      title: '房型',
      dataIndex: 'roomTypeId',
      width: 200,
      render: (value: string) => roomNameOf.get(value) ?? value,
    },
    {
      title: '方案',
      dataIndex: 'translations',
      width: 180,
      render: (value: RatePlanTranslation[]) => value.find((item) => item.locale === 'zh-CN')?.name ?? '—',
    },
    { title: '编码', dataIndex: 'code', width: 140 },
    {
      title: '早餐',
      dataIndex: 'mealType',
      width: 110,
      render: (value: string, row) =>
        value === 'breakfast' ? '含早' + (row.breakfastCount > 0 ? ' ×' + row.breakfastCount : '') : '不含早',
    },
    {
      title: '取消',
      dataIndex: 'cancellationPolicyCode',
      width: 180,
      render: (value: string) => CANCEL_LABEL[value] ?? value,
    },
    {
      title: '支付',
      dataIndex: 'paymentMode',
      width: 110,
      render: (value: string) => <Tag color={value === 'online_split' ? 'blue' : 'gold'}>{PAY_LABEL[value] ?? value}</Tag>,
    },
    {
      title: '调整价',
      dataIndex: 'priceAdjustmentFen',
      width: 110,
      render: (value: number) => (value === 0 ? '—' : (value > 0 ? '+' : '') + formatFen(value)),
    },
    {
      title: '晚数',
      width: 100,
      render: (_value, row) => (row.maxNights ? row.minNights + '–' + row.maxNights + ' 晚' : '≥' + row.minNights + ' 晚'),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value: string) => <Tag color={value === 'active' ? 'green' : 'default'}>{value === 'active' ? '在售' : '已归档'}</Tag>,
    },
    {
      title: '操作',
      width: 170,
      render: (_value, row) => (
        <Space>
          <Button size="small" onClick={() => openEdit(row)} data-testid="rate-plan-edit">
            编辑
          </Button>
          <Button
            size="small"
            onClick={() => {
              setPricePlan(row);
              setPriceFrom('');
              setPriceTo('');
              setPriceAdjustYuan(0);
              setPriceClosed(false);
              setPriceOpen(true);
            }}
            data-testid="rate-plan-prices"
          >
            日期价格
          </Button>
          <Popconfirm title="归档后该方案不可再售，历史订单不受影响" onConfirm={() => void archive(row)}>
            <Button size="small" danger disabled={row.status === 'archived'} data-testid="rate-plan-archive">
              归档
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div className="ktt-admin-page" data-testid="rate-plans-page">
      <Typography.Title level={4}>价格方案</Typography.Title>
      <Typography.Paragraph type="secondary">
        房型决定库存池；价格方案决定早餐、取消政策、支付方式与加价。同一房型可挂多个方案。
      </Typography.Paragraph>
      <Card size="small">
        <div className="ktt-admin-toolbar">
          <Select
            allowClear
            placeholder="按房型筛选"
            style={{ width: 260 }}
            value={roomTypeFilter || undefined}
            onChange={(value) => setRoomTypeFilter(value ?? '')}
            options={(roomTypes.data?.items ?? []).map((room) => ({
              value: room.roomTypeId,
              label: room.nameZh + '（' + room.code + '）',
            }))}
          />
          <Button type="primary" onClick={openCreate} data-testid="rate-plan-create">
            新建方案
          </Button>
        </div>
        {plans.error ? <Typography.Paragraph type="danger">{plans.error}</Typography.Paragraph> : null}
        <Table<RatePlanRow>
          rowKey="ratePlanId"
          loading={plans.loading}
          columns={columns}
          dataSource={plans.data?.items ?? []}
          pagination={false}
        />
      </Card>

      <Modal
        open={priceOpen}
        title={pricePlan ? '日期价格 · ' + pricePlan.code : '日期价格'}
        onCancel={() => setPriceOpen(false)}
        onOk={() => void savePrices()}
        okText="保存"
        destroyOnClose
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          <Space>
            <Input placeholder="开始 YYYY-MM-DD" value={priceFrom} onChange={(event) => setPriceFrom(event.target.value)} style={{ width: 170 }} />
            <Input placeholder="结束 YYYY-MM-DD" value={priceTo} onChange={(event) => setPriceTo(event.target.value)} style={{ width: 170 }} />
          </Space>
          <Space>
            <span>差价（元）</span>
            <InputNumber value={priceAdjustYuan} onChange={(value) => setPriceAdjustYuan(Number(value ?? 0))} style={{ width: 140 }} />
            <span>关闭售卖</span>
            <Switch checked={priceClosed} onChange={setPriceClosed} />
          </Space>
          <Typography.Text type="secondary">
            对区间内每天统一设置；关闭售卖后该方案在这些日期不出现在报价中。单次最多 31 天。
          </Typography.Text>
        </Space>
      </Modal>

      <Modal
        open={modalOpen}
        title={editing ? '编辑价格方案' : '新建价格方案'}
        onCancel={() => setModalOpen(false)}
        onOk={() => void submit()}
        confirmLoading={submitting}
        destroyOnClose
      >
        <Form form={form} layout="vertical">
          {!editing ? (
            <>
              <Form.Item name="roomTypeId" label="房型" rules={[{ required: true, message: '请选择房型' }]}>
                <Select
                  options={(roomTypes.data?.items ?? []).map((room) => ({
                    value: room.roomTypeId,
                    label: room.nameZh + '（' + room.code + '）',
                  }))}
                />
              </Form.Item>
              <Form.Item
                name="code"
                label="方案编码"
                rules={[{ required: true, message: '请输入编码' }]}
                extra="仅字母数字下划线横线，例如 STANDARD / BREAKFAST"
              >
                <Input />
              </Form.Item>
            </>
          ) : null}
          <Form.Item name="nameZh" label="中文名称" rules={[{ required: true, message: '请输入中文名称' }]}>
            <Input maxLength={60} />
          </Form.Item>
          <Form.Item name="nameRu" label="俄语名称（可空）">
            <Input maxLength={60} />
          </Form.Item>
          <Form.Item name="nameKk" label="哈萨克语名称（可空）">
            <Input maxLength={60} />
          </Form.Item>
          <Space size="large">
            <Form.Item name="mealType" label="早餐">
              <Select style={{ width: 140 }} options={[{ value: 'none', label: '不含早' }, { value: 'breakfast', label: '含早' }]} />
            </Form.Item>
            <Form.Item name="breakfastCount" label="早餐份数">
              <InputNumber min={0} max={8} style={{ width: 120 }} />
            </Form.Item>
          </Space>
          <Form.Item name="cancellationPolicyCode" label="取消政策">
            <Select
              options={[
                { value: 'non_refundable', label: '不可取消' },
                { value: 'free_before_18_local_day_before', label: '前一天 18:00 前免费取消' },
                { value: 'manual_review', label: '人工确认' },
              ]}
            />
          </Form.Item>
          <Form.Item name="paymentMode" label="支付方式">
            <Select options={[{ value: 'online_split', label: '在线支付（分账）' }, { value: 'pay_at_hotel', label: '到店现付' }]} />
          </Form.Item>
          <Space size="large">
            <Form.Item name="priceAdjustmentFen" label="加价（分，可为负）">
              <InputNumber min={-1000000} max={100000000} style={{ width: 180 }} />
            </Form.Item>
            <Form.Item name="minNights" label="最少晚数">
              <InputNumber min={1} max={30} style={{ width: 110 }} />
            </Form.Item>
            <Form.Item name="maxNights" label="最多晚数（可空）">
              <InputNumber min={1} max={30} style={{ width: 130 }} />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </div>
  );
}
