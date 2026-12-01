/**
 * apps/admin/src/pages/PromotionsPage.tsx —— 推广投放管理（ARCH_SPEC_redesign_v2 §5.1.3）
 *
 * 列表 / 新建（三语齐全才可发布）/ 编辑 / 归档。写操作走 Idempotency-Key + 乐观锁。
 */
import { useState } from 'react';
import { App, Button, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { useAsync } from '../lib/use-async.ts';

const PLACEMENTS = [
  { value: 'HOME_BANNER', label: '首页通栏 AD-01' },
  { value: 'HOME_NEARBY_SLOT_3', label: '首页原生卡 AD-02' },
  { value: 'CHAT_INLINE', label: '对话插卡 AD-03' },
  { value: 'STAY_LIST_SLOT_3', label: '吃住列表 AD-04' },
  { value: 'SHOP_RESULTS_FOOTER', label: '代搜结果 AD-05' },
  { value: 'RIDE_FOOTER', label: '出行底部 AD-06' },
];
const STATUSES = [
  { value: 'draft', label: '草稿' },
  { value: 'scheduled', label: '已排期' },
  { value: 'active', label: '投放中' },
  { value: 'paused', label: '已暂停' },
  { value: 'archived', label: '已归档' },
];
const TARGET_TYPES = [
  { value: 'external_url', label: '外部链接' },
  { value: 'app_target', label: '站内跳转' },
];
const LOCALES = [
  { value: 'zh-CN', label: '中文' },
  { value: 'ru-RU', label: 'Русский' },
  { value: 'kk-KZ', label: 'Қазақша' },
];

interface PromotionRow {
  id: string;
  campaignCode: string;
  advertiserName: string;
  placement: string;
  status: string;
  targetType: string;
  targetValue: string;
  imageUrl: string | null;
  priority: number;
  startsAt: string;
  endsAt: string;
  version: number;
}

interface ListData {
  items: PromotionRow[];
  nextCursor: string | null;
}

const placementLabel = (v: string) => PLACEMENTS.find((p) => p.value === v)?.label ?? v;
const statusLabel = (v: string) => STATUSES.find((s) => s.value === v)?.label ?? v;

export function PromotionsPage() {
  const { message } = App.useApp();
  const [status, setStatus] = useState<string | undefined>(undefined);
  const [placement, setPlacement] = useState<string | undefined>(undefined);
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<PromotionRow | null>(null);
  const [form] = Form.useForm();

  const { data, error, loading, reload } = useAsync(
    () =>
      apiFetch<ListData>(
        '/admin/promotions?' +
          new URLSearchParams(
            Object.entries({ status, placement }).filter(([, v]) => Boolean(v)) as [string, string][],
          ).toString(),
      ),
    [status, placement],
  );

  const openCreate = (): void => {
    setEditing(null);
    form.resetFields();
    setCreateOpen(true);
  };

  const openEdit = (row: PromotionRow): void => {
    setEditing(row);
    form.setFieldsValue({
      campaignCode: row.campaignCode,
      advertiserName: row.advertiserName,
      placement: row.placement,
      targetType: row.targetType,
      targetValue: row.targetValue,
      imageUrl: row.imageUrl ?? undefined,
      priority: row.priority,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
    });
    setCreateOpen(true);
  };

  /** 编辑走 PATCH（部分字段 + version 乐观锁）；不改译文，避免与列表返回值缺译文冲突。 */
  const submitEdit = async (row: PromotionRow): Promise<void> => {
    const values = form.getFieldsValue();
    try {
      await apiFetch('/admin/promotions/' + row.id, {
        method: 'PATCH',
        headers: withIdempotency(),
        body: {
          version: row.version,
          campaignCode: values.campaignCode,
          advertiserName: values.advertiserName,
          placement: values.placement,
          targetType: values.targetType,
          targetValue: values.targetValue,
          imageUrl: values.imageUrl || undefined,
          priority: values.priority ?? 100,
          startsAt: values.startsAt,
          endsAt: values.endsAt,
        },
      });
      message.success('已保存推广');
      setCreateOpen(false);
      setEditing(null);
      form.resetFields();
      reload();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    }
  };

  const submitCreate = async () => {
    if (editing) {
      await submitEdit(editing);
      return;
    }
    const values = await form.validateFields();
    try {
      await apiFetch('/admin/promotions', {
        method: 'POST',
        headers: withIdempotency(),
        body: {
          campaignCode: values.campaignCode,
          advertiserName: values.advertiserName,
          placement: values.placement,
          targetType: values.targetType,
          targetValue: values.targetValue,
          imageUrl: values.imageUrl || undefined,
          priority: values.priority ?? 100,
          startsAt: values.startsAt,
          endsAt: values.endsAt,
          translations: LOCALES.map((l) => ({
            locale: l.value,
            sponsorLabel: values['sponsor_' + l.value],
            title: values['title_' + l.value],
            subtitle: values['subtitle_' + l.value] || undefined,
            ctaLabel: values['cta_' + l.value],
          })),
        },
      });
      message.success('已创建推广');
      setCreateOpen(false);
      form.resetFields();
      reload();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '创建失败');
    }
  };

  const archive = async (row: PromotionRow) => {
    try {
      await apiFetch('/admin/promotions/' + row.id, {
        method: 'DELETE',
        headers: withIdempotency(),
        body: { reason: '运营归档' },
      });
      message.success('已归档');
      reload();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '归档失败');
    }
  };

  const togglePause = async (row: PromotionRow) => {
    try {
      await apiFetch('/admin/promotions/' + row.id, {
        method: 'PATCH',
        headers: withIdempotency(),
        body: {
          version: row.version,
          status: row.status === 'paused' ? 'active' : 'paused',
        },
      });
      message.success('已更新状态');
      reload();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '更新失败');
    }
  };

  const columns: TableColumnsType<PromotionRow> = [
    { title: '编码', dataIndex: 'campaignCode', width: 130 },
    { title: '广告主', dataIndex: 'advertiserName', width: 140 },
    { title: '投放位', dataIndex: 'placement', width: 150, render: placementLabel },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (v: string) => <Tag color={v === 'active' ? 'green' : v === 'archived' ? 'default' : 'blue'}>{statusLabel(v)}</Tag>,
    },
    { title: '时间窗', render: (_v, row) => row.startsAt.slice(0, 10) + ' ~ ' + row.endsAt.slice(0, 10) },
    {
      title: '操作',
      width: 160,
      render: (_v, row) => (
        <Space>
          {row.status === 'active' || row.status === 'paused' ? (
            <Button size="small" onClick={() => void togglePause(row)}>
              {row.status === 'paused' ? '恢复' : '暂停'}
            </Button>
          ) : null}
          <Button size="small" onClick={() => openEdit(row)} data-testid={'promo-edit-' + row.campaignCode}>
            编辑
          </Button>
          <Popconfirm title="归档该推广？" onConfirm={() => void archive(row)}>
            <Button size="small" danger>
              归档
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div className="ktt-admin-page" data-testid="promotions-page">
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        <Space wrap>
          <Typography.Title level={4} style={{ margin: 0 }}>
            推广投放
          </Typography.Title>
        </Space>
        <Space wrap>
          <Select
            allowClear
            placeholder="状态"
            style={{ width: 140 }}
            options={STATUSES}
            value={status}
            onChange={setStatus}
            data-testid="promo-status"
          />
          <Select
            allowClear
            placeholder="投放位"
            style={{ width: 180 }}
            options={PLACEMENTS}
            value={placement}
            onChange={setPlacement}
            data-testid="promo-placement"
          />
          <Button type="primary" onClick={openCreate} data-testid="promo-create">
            新建推广
          </Button>
        </Space>
        {error ? <Typography.Paragraph type="danger">{error}</Typography.Paragraph> : null}
        <Table<PromotionRow> rowKey="id" loading={loading} columns={columns} dataSource={data?.items ?? []} pagination={false} />
      </Space>

      <Modal
        title={editing ? '编辑推广' : '新建推广'}
        open={createOpen}
        onOk={() => void submitCreate()}
        onCancel={() => {
          setCreateOpen(false);
          setEditing(null);
          form.resetFields();
        }}
        okText={editing ? '保存' : '创建'}
        width={640}
        destroyOnClose
      >
        <Form form={form} layout="vertical">
          <Space wrap>
            <Form.Item label="活动编码" name="campaignCode" rules={[{ required: true, pattern: /^[A-Z0-9_]{3,48}$/ }]}>
              <Input style={{ width: 200 }} placeholder="HOME_BANNER_001" />
            </Form.Item>
            <Form.Item label="广告主" name="advertiserName" rules={[{ required: true }]}>
              <Input style={{ width: 200 }} />
            </Form.Item>
          </Space>
          <Space wrap>
            <Form.Item label="投放位" name="placement" rules={[{ required: true }]}>
              <Select style={{ width: 180 }} options={PLACEMENTS} />
            </Form.Item>
            <Form.Item label="目标类型" name="targetType" rules={[{ required: true }]} initialValue="external_url">
              <Select style={{ width: 140 }} options={TARGET_TYPES} />
            </Form.Item>
            <Form.Item label="目标值" name="targetValue" rules={[{ required: true }]}>
              <Input style={{ width: 240 }} placeholder="https://... 或 /stay" />
            </Form.Item>
          </Space>
          <Space wrap>
            <Form.Item label="图片 URL" name="imageUrl">
              <Input style={{ width: 260 }} placeholder="https://" />
            </Form.Item>
            <Form.Item label="优先级" name="priority" initialValue={100}>
              <InputNumber min={0} max={1000} />
            </Form.Item>
            <Form.Item label="开始" name="startsAt" rules={[{ required: true }]}>
              <Input placeholder="2026-01-01T00:00:00Z" style={{ width: 200 }} />
            </Form.Item>
            <Form.Item label="结束" name="endsAt" rules={[{ required: true }]}>
              <Input placeholder="2026-12-31T00:00:00Z" style={{ width: 200 }} />
            </Form.Item>
          </Space>
          <Typography.Text strong>三语内容（三语齐全才可发布）</Typography.Text>
          {LOCALES.map((l) => (
            <Space key={l.value} wrap style={{ width: '100%', marginTop: 8 }}>
              <Typography.Text type="secondary" style={{ width: 56 }}>
                {l.label}
              </Typography.Text>
              <Form.Item label="赞助方" name={'sponsor_' + l.value} rules={[{ required: true }]}>
                <Input style={{ width: 140 }} />
              </Form.Item>
              <Form.Item label="标题" name={'title_' + l.value} rules={[{ required: true }]}>
                <Input style={{ width: 200 }} />
              </Form.Item>
              <Form.Item label="副标题" name={'subtitle_' + l.value}>
                <Input style={{ width: 200 }} />
              </Form.Item>
              <Form.Item label="CTA" name={'cta_' + l.value} rules={[{ required: true }]}>
                <Input style={{ width: 120 }} />
              </Form.Item>
            </Space>
          ))}
        </Form>
      </Modal>
    </div>
  );
}
