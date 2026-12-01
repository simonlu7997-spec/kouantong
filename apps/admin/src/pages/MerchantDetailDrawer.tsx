/**
 * apps/admin/src/pages/MerchantDetailDrawer.tsx —— 商家 8 组维度完整档案。
 *
 * 分组（对应商家库 v2 设计）：
 *  1 概览（状态/来源/可信度/口碑）  2 标识  3 类目  4 位置
 *  5 营业  6 价格与交易  7 内容  8 资质与治理
 */
import { useEffect, useState } from 'react';
import {
  App,
  Button,
  DatePicker,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { apiFetch } from '../lib/api.ts';
import { useAsync } from '../lib/use-async.ts';
import { MerchantProfileEditForm } from './MerchantProfileEditForm.tsx';
import { DealPanel, HighlightPanel, LicensePanel, MediaPanel } from './MerchantSubResources.tsx';

interface MerchantFull {
  merchant: {
    id: string;
    category: string;
    categoryCode: string | null;
    legalName: string;
    displayName: string;
    nameRu: string | null;
    nameKk: string | null;
    aliases: string[];
    brandName: string | null;
    branchName: string | null;
    addressText: string;
    province: string | null;
    city: string | null;
    district: string | null;
    businessArea: string | null;
    floor: string | null;
    shopNo: string | null;
    longitude: number | null;
    latitude: number | null;
    priceBand: string | null;
    avgPriceFen: number | null;
    currency: string;
    acceptsAlipay: boolean;
    acceptsWechat: boolean;
    acceptsCash: boolean;
    acceptsCard: boolean;
    invoiceSupported: boolean;
    reservationSupported: boolean;
    introZh: string | null;
    introRu: string | null;
    introKk: string | null;
    halal: boolean;
    supportsKazakh: boolean;
    supportsRussian: boolean;
    parkingTags: string[];
    featureTags: string[];
    status: string;
    verificationStatus: string;
    dataSource: string;
    confidence: number;
    amapPoiId: string | null;
    lastVerifiedAt: string | null;
    importedAt: string | null;
    createdAt: string;
    updatedAt: string;
  };
  categoryPath: Array<{ code: string; name_zh: string; level: number }>;
  businessHours: Array<{ weekday: number; open_time: string | null; close_time: string | null; is_closed: boolean }>;
  specialHours: Array<{ on_date: string; is_closed: boolean; open_time: string | null; close_time: string | null; note: string | null }>;
  media: Array<{ id: string; kind: string; url: string; caption_zh: string | null; license_type: string; license_ref: string | null; sort_order: number }>;
  highlights: Array<{ id: string; kind: string; name_zh: string; price_fen: number | null; sort_order: number }>;
  deals: Array<{ id: string; title_zh: string; price_fen: number; original_price_fen: number | null; valid_from: string | null; valid_to: string | null; status: string }>;
  licenses: Array<{ id: string; license_type: string; license_no: string | null; issued_by: string | null; valid_from: string | null; valid_to: string | null; status: string }>;
  rating: { review_count: number; rating_avg: string | number; rating_distribution: unknown; updated_at: string } | null;
  facilities: string[];
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function yuan(fen: number | null | undefined): string {
  return fen === null || fen === undefined ? '—' : '¥' + (fen / 100).toFixed(2);
}

function yesNo(value: boolean): string {
  return value ? '是' : '否';
}

/** P1-01：特殊营业日编辑（运营维护）。 */
function SpecialHoursEditor(props: { merchantId: string; onChanged: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const { data, reload } = useAsync(
    () =>
      apiFetch<{
        items: Array<{ id: string; onDate: string; isClosed: boolean; openTime: string | null; closeTime: string | null; note: string | null }>;
      }>('/admin/merchants/' + props.merchantId + '/special-hours'),
    [props.merchantId],
  );

  const submit = async (): Promise<void> => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      await apiFetch('/admin/merchants/' + props.merchantId + '/special-hours', {
        method: 'POST',
        body: {
          date: values.date.format('YYYY-MM-DD'),
          isClosed: Boolean(values.isClosed),
          openTime: values.isClosed ? null : values.openTime || null,
          closeTime: values.isClosed ? null : values.closeTime || null,
          note: values.note || null,
        },
      });
      message.success('已保存特殊营业日');
      setOpen(false);
      form.resetFields();
      reload();
      props.onChanged();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string): Promise<void> => {
    try {
      await apiFetch('/admin/merchants/' + props.merchantId + '/special-hours/' + id, { method: 'DELETE' });
      message.success('已删除');
      reload();
      props.onChanged();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '删除失败');
    }
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Button size="small" onClick={() => { setOpen(true); form.setFieldsValue({ isClosed: false }); }} data-testid="special-hour-create">
        新增特殊营业日
      </Button>
      <Table
        size="small"
        rowKey="id"
        pagination={false}
        dataSource={data?.items ?? []}
        columns={[
          { title: '日期', dataIndex: 'onDate' },
          { title: '状态', dataIndex: 'isClosed', render: (value: boolean) => (value ? '休息' : '营业') },
          { title: '开始', dataIndex: 'openTime', render: (value: string | null) => value ?? '—' },
          { title: '结束', dataIndex: 'closeTime', render: (value: string | null) => value ?? '—' },
          { title: '备注', dataIndex: 'note', render: (value: string | null) => value ?? '—' },
          {
            title: '操作',
            width: 90,
            render: (_value, row) => (
              <Popconfirm title="删除该特殊营业日？" onConfirm={() => void remove(row.id)}>
                <Button size="small" danger>删除</Button>
              </Popconfirm>
            ),
          },
        ]}
      />
      <Modal open={open} title="新增特殊营业日" onCancel={() => setOpen(false)} onOk={() => void submit()} confirmLoading={saving} destroyOnClose>
        <Form form={form} layout="vertical">
          <Form.Item name="date" label="日期" rules={[{ required: true, message: '请选择日期' }]}>
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="isClosed" label="是否休息" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Space size="large">
            <Form.Item name="openTime" label="开始（HH:MM）">
              <Input placeholder="09:00" style={{ width: 120 }} />
            </Form.Item>
            <Form.Item name="closeTime" label="结束（HH:MM）">
              <Input placeholder="22:00" style={{ width: 120 }} />
            </Form.Item>
          </Space>
          <Form.Item name="note" label="备注">
            <Input maxLength={200} />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}

/**
 * initialTab：打开时定位到哪个分组。列表上的「查看」用 overview，
 * 「编辑」用 edit —— 两者复用同一套档案组件，避免出现两份字段集不一致的表单。
 */
export function MerchantDetailDrawer(props: {
  merchantId: string | null;
  onClose: () => void;
  initialTab?: string;
  /** 档案保存成功后通知外层（列表页需要刷新，否则关掉抽屉仍显示旧名称）。 */
  onMerchantSaved?: () => void;
}) {
  const [activeKey, setActiveKey] = useState<string>(props.initialTab ?? 'overview');
  useEffect(() => {
    if (props.merchantId) setActiveKey(props.initialTab ?? 'overview');
  }, [props.merchantId, props.initialTab]);
  const { data, loading, error, reload } = useAsync(
    () => (props.merchantId ? apiFetch<MerchantFull>('/admin/merchants/' + props.merchantId + '/full') : Promise.resolve(null)),
    [props.merchantId],
  );

  const todayWeekday = new Date().getDay();
  const todayHour = data?.businessHours.find((row) => row.weekday === todayWeekday) ?? null;

  const tabs = data
    ? [
        {
          key: 'edit',
          label: '编辑档案',
          children: (
            <MerchantProfileEditForm
              merchant={data.merchant}
              businessHours={data.businessHours.map((row) => ({
                weekday: row.weekday,
                isClosed: row.is_closed,
                open_time: row.open_time,
                close_time: row.close_time,
              }))}
              facilities={data.facilities}
              onSaved={() => {
                reload();
                props.onMerchantSaved?.();
              }}
            />
          ),
        },
        {
          key: 'completeness',
          label: '内容核对',
          children: (() => {
            const mediaCount = data.media.filter((item) => item.kind === 'cover' || item.kind === 'gallery').length;
            const hasIntro = [data.merchant.introZh, data.merchant.introRu, data.merchant.introKk].some(
              (value) => typeof value === 'string' && value.trim().length > 0,
            );
            const hasCoord = data.merchant.longitude !== null && data.merchant.latitude !== null;
            const checks = [
              { label: '封面 / 图集', ok: mediaCount > 0, hint: '缺图时 H5 显示占位块' },
              { label: '营业时间', ok: data.businessHours.length > 0, hint: '用户看不到营业状态' },
              { label: '商家简介', ok: hasIntro, hint: '详情页显示「暂未填写」' },
              { label: '设施', ok: data.facilities.length > 0, hint: '详情页设施块隐藏' },
              { label: '坐标', ok: hasCoord, hint: '无法导航' },
            ];
            const missing = checks.filter((item) => !item.ok);
            return (
              <Space direction="vertical" style={{ width: '100%' }}>
                <Typography.Text type={missing.length === 0 ? 'success' : 'warning'}>
                  {missing.length === 0 ? '内容完整' : missing.length + ' 项待补'}
                </Typography.Text>
                {checks.map((item) => (
                  <div key={item.label} className="ktt-row">
                    <Typography.Text>{item.label}</Typography.Text>
                    {item.ok ? <Tag color="green">已具备</Tag> : <Tag color="red">{item.hint}</Tag>}
                  </div>
                ))}
              </Space>
            );
          })(),
        },
        {
          key: 'overview',
          label: '概览',
          children: (
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="状态">{data.merchant.status}</Descriptions.Item>
              <Descriptions.Item label="核验状态">{data.merchant.verificationStatus}</Descriptions.Item>
              <Descriptions.Item label="数据来源">{data.merchant.dataSource}</Descriptions.Item>
              <Descriptions.Item label="可信度">{data.merchant.confidence}</Descriptions.Item>
              <Descriptions.Item label="口碑">
                {data.rating
                  ? String(data.rating.rating_avg) + ' 分 / ' + data.rating.review_count + ' 条'
                  : '暂无评价'}
              </Descriptions.Item>
              <Descriptions.Item label="高德 POI ID">{data.merchant.amapPoiId ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="导入时间">{data.merchant.importedAt ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="最后核验">{data.merchant.lastVerifiedAt ?? '—'}</Descriptions.Item>
            </Descriptions>
          ),
        },
        {
          key: 'identity',
          label: '标识',
          children: (
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="展示名" span={2}>{data.merchant.displayName}</Descriptions.Item>
              <Descriptions.Item label="法定名" span={2}>{data.merchant.legalName}</Descriptions.Item>
              <Descriptions.Item label="俄语名">{data.merchant.nameRu ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="哈语名">{data.merchant.nameKk ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="品牌">{data.merchant.brandName ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="分店">{data.merchant.branchName ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="别名" span={2}>
                {data.merchant.aliases.length > 0 ? data.merchant.aliases.join('、') : '—'}
              </Descriptions.Item>
            </Descriptions>
          ),
        },
        {
          key: 'category',
          label: '类目',
          children: (
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="类目路径">
                {data.categoryPath.length > 0 ? (
                  <Space wrap>
                    {data.categoryPath.map((item, index) => (
                      <span key={item.code}>
                        {index > 0 ? <Typography.Text type="secondary"> › </Typography.Text> : null}
                        <Tag>{item.name_zh}（{item.code}）</Tag>
                      </span>
                    ))}
                  </Space>
                ) : (
                  '未归类'
                )}
              </Descriptions.Item>
              <Descriptions.Item label="旧枚举">{data.merchant.category}</Descriptions.Item>
            </Descriptions>
          ),
        },
        {
          key: 'location',
          label: '位置',
          children: (
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="地址" span={2}>{data.merchant.addressText}</Descriptions.Item>
              <Descriptions.Item label="省">{data.merchant.province ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="市">{data.merchant.city ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="区">{data.merchant.district ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="商圈">{data.merchant.businessArea ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="楼层">{data.merchant.floor ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="铺位">{data.merchant.shopNo ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="坐标" span={2}>
                {data.merchant.longitude !== null && data.merchant.latitude !== null
                  ? data.merchant.longitude + ', ' + data.merchant.latitude
                  : '缺坐标'}
              </Descriptions.Item>
            </Descriptions>
          ),
        },
        {
          key: 'hours',
          label: '营业',
          children:
            data.businessHours.length === 0 && data.specialHours.length === 0 ? (
              <Empty description="暂无结构化营业时间" />
            ) : (
              <Space direction="vertical" style={{ width: '100%' }}>
                <Typography.Text>
                  今日：{!todayHour || todayHour.is_closed ? '休息' : (todayHour.open_time ?? '') + '–' + (todayHour.close_time ?? '')}
                </Typography.Text>
                <Table
                  size="small"
                  rowKey="weekday"
                  pagination={false}
                  dataSource={data.businessHours}
                  columns={[
                    { title: '星期', dataIndex: 'weekday', render: (value: number) => WEEKDAYS[value] ?? String(value) },
                    { title: '营业', dataIndex: 'is_closed', render: (value: boolean) => (value ? '休息' : '营业') },
                    { title: '开始', dataIndex: 'open_time', render: (value: string | null) => value ?? '—' },
                    { title: '结束', dataIndex: 'close_time', render: (value: string | null) => value ?? '—' },
                  ]}
                />
                <SpecialHoursEditor merchantId={data.merchant.id} onChanged={reload} />
                <Table
                  size="small"
                  rowKey="on_date"
                  pagination={false}
                  dataSource={data.specialHours}
                  columns={[
                    { title: '日期', dataIndex: 'on_date' },
                    { title: '状态', dataIndex: 'is_closed', render: (value: boolean) => (value ? '休息' : '营业') },
                    { title: '开始', dataIndex: 'open_time', render: (value: string | null) => value ?? '—' },
                    { title: '结束', dataIndex: 'close_time', render: (value: string | null) => value ?? '—' },
                    { title: '备注', dataIndex: 'note', render: (value: string | null) => value ?? '—' },
                  ]}
                />
              </Space>
            ),
        },
        {
          key: 'pricing',
          label: '价格与交易',
          children: (
            <Space direction="vertical" style={{ width: '100%' }}>
              <Descriptions column={2} size="small" bordered>
                <Descriptions.Item label="人均">{yuan(data.merchant.avgPriceFen)}</Descriptions.Item>
                <Descriptions.Item label="价格带">{data.merchant.priceBand ?? '—'}</Descriptions.Item>
                <Descriptions.Item label="支付宝">{yesNo(data.merchant.acceptsAlipay)}</Descriptions.Item>
                <Descriptions.Item label="微信支付">{yesNo(data.merchant.acceptsWechat)}</Descriptions.Item>
                <Descriptions.Item label="现金">{yesNo(data.merchant.acceptsCash)}</Descriptions.Item>
                <Descriptions.Item label="刷卡">{yesNo(data.merchant.acceptsCard)}</Descriptions.Item>
                <Descriptions.Item label="可开票">{yesNo(data.merchant.invoiceSupported)}</Descriptions.Item>
                <Descriptions.Item label="可预订">{yesNo(data.merchant.reservationSupported)}</Descriptions.Item>
              </Descriptions>
              <Typography.Text strong>团购 / 代金券</Typography.Text>
              <DealPanel merchantId={data.merchant.id} items={data.deals} onChanged={reload} />
            </Space>
          ),
        },
        {
          key: 'content',
          label: '内容',
          children: (
            <Space direction="vertical" style={{ width: '100%' }}>
              <Descriptions column={1} size="small" bordered>
                <Descriptions.Item label="简介（中）">{data.merchant.introZh ?? '—'}</Descriptions.Item>
                <Descriptions.Item label="简介（俄）">{data.merchant.introRu ?? '—'}</Descriptions.Item>
                <Descriptions.Item label="简介（哈）">{data.merchant.introKk ?? '—'}</Descriptions.Item>
              </Descriptions>
              <Typography.Text strong>媒体（必须带授权类型）</Typography.Text>
              <MediaPanel merchantId={data.merchant.id} items={data.media} onChanged={reload} />
              <Typography.Text strong>推荐项</Typography.Text>
              <HighlightPanel merchantId={data.merchant.id} items={data.highlights} onChanged={reload} />
            </Space>
          ),
        },
        {
          key: 'governance',
          label: '资质与治理',
          children: (
            <Space direction="vertical" style={{ width: '100%' }}>
              <Descriptions column={2} size="small" bordered>
                <Descriptions.Item label="数据来源">{data.merchant.dataSource}</Descriptions.Item>
                <Descriptions.Item label="可信度">{data.merchant.confidence}</Descriptions.Item>
                <Descriptions.Item label="清真">{yesNo(data.merchant.halal)}</Descriptions.Item>
                <Descriptions.Item label="俄语服务">{yesNo(data.merchant.supportsRussian)}</Descriptions.Item>
                <Descriptions.Item label="哈语服务">{yesNo(data.merchant.supportsKazakh)}</Descriptions.Item>
                <Descriptions.Item label="设施">{data.facilities.length > 0 ? data.facilities.join('、') : '—'}</Descriptions.Item>
                <Descriptions.Item label="创建时间">{data.merchant.createdAt}</Descriptions.Item>
                <Descriptions.Item label="更新时间">{data.merchant.updatedAt}</Descriptions.Item>
              </Descriptions>
              <Typography.Text strong>资质证照</Typography.Text>
              <LicensePanel merchantId={data.merchant.id} items={data.licenses} onChanged={reload} />
            </Space>
          ),
        },
      ]
    : [];

  return (
    <Drawer
      title={data ? data.merchant.displayName : '商家档案'}
      width={760}
      open={props.merchantId !== null}
      onClose={props.onClose}
      destroyOnClose
      data-testid="merchant-detail-drawer"
    >
      {loading ? <Spin /> : null}
      {error ? <Typography.Paragraph type="danger">{error}</Typography.Paragraph> : null}
      {data ? <Tabs activeKey={activeKey} onChange={setActiveKey} items={tabs} /> : null}
    </Drawer>
  );
}
