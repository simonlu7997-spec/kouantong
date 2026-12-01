/**
 * apps/admin/src/pages/MerchantSubResources.tsx —— 商家子资源增删面板。
 *
 * 四个面板：媒体 / 证照 / 团购券 / 推荐项。
 * 每个面板自带「新增」弹窗与「删除」确认，写入后回调 onChanged() 让抽屉重新拉取。
 * 媒体强制要求 license_type（授权类型），避免无授权搬运图片。
 */
import { useState } from 'react';
import { App, Button, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Table, Tag } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';

interface BaseProps {
  merchantId: string;
  onChanged: () => void;
}

async function post(path: string, body: unknown): Promise<void> {
  await apiFetch(path, { method: 'POST', headers: withIdempotency(), body });
}

async function remove(path: string): Promise<void> {
  await apiFetch(path, { method: 'DELETE', headers: withIdempotency() });
}

async function patch(path: string, body: unknown): Promise<void> {
  await apiFetch(path, { method: 'PATCH', headers: withIdempotency(), body });
}

function yuan(fen: number | null | undefined): string {
  return fen === null || fen === undefined ? '—' : '¥' + (fen / 100).toFixed(2);
}

// ── 媒体 ───────────────────────────────────────────────────────────────
export interface MediaRow {
  id: string;
  kind: string;
  url: string;
  caption_zh: string | null;
  license_type: string;
  license_ref: string | null;
}

export function MediaPanel(props: BaseProps & { items: MediaRow[] }) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm();

  const submit = async (): Promise<void> => {
    const values = await form.validateFields();
    try {
      await post('/admin/merchants/' + props.merchantId + '/media', {
        kind: values.kind,
        url: values.url,
        licenseType: values.licenseType,
        captionZh: values.captionZh || undefined,
        licenseRef: values.licenseRef || undefined,
        attribution: values.attribution || undefined,
        sortOrder: values.sortOrder ?? 0,
      });
      message.success('已添加媒体');
      setOpen(false);
      form.resetFields();
      props.onChanged();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '添加失败');
    }
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Button type="primary" size="small" onClick={() => setOpen(true)} data-testid="media-add">
        新增媒体
      </Button>
      <Table
        size="small"
        rowKey="id"
        pagination={false}
        dataSource={props.items}
        columns={[
          { title: '类型', dataIndex: 'kind', width: 90 },
          { title: 'URL', dataIndex: 'url', ellipsis: true },
          {
            title: '授权',
            dataIndex: 'license_type',
            width: 140,
            render: (value: string) => <Tag color={value === 'amap_poi' ? 'orange' : 'green'}>{value}</Tag>,
          },
          { title: '授权凭证', dataIndex: 'license_ref', width: 140, render: (v: string | null) => v ?? '—' },
          {
            title: '排序',
            dataIndex: 'sort_order',
            width: 100,
            render: (value: number, row) => (
              <InputNumber
                size="small"
                min={0}
                max={999}
                defaultValue={value ?? 0}
                onBlur={async (event) => {
                  const next = Number(event.target.value);
                  if (!Number.isFinite(next) || next === value) return;
                  await patch('/admin/merchants/' + props.merchantId + '/media/' + row.id, { sortOrder: next });
                  message.success('排序已更新');
                  props.onChanged();
                }}
              />
            ),
          },
          {
            title: '操作',
            width: 200,
            render: (_v, row) => (
              <>
                <Button
                  size="small"
                  onClick={async () => {
                    await patch('/admin/merchants/' + props.merchantId + '/media/' + row.id, { kind: 'cover' });
                    message.success('已设为封面');
                    props.onChanged();
                  }}
                >
                  设为封面
                </Button>
                <Popconfirm
                  title="删除该媒体？"
                  onConfirm={async () => {
                    await remove('/admin/merchants/' + props.merchantId + '/media/' + row.id);
                    message.success('已删除');
                    props.onChanged();
                  }}
                >
                  <Button size="small" danger>
                    删除
                  </Button>
                </Popconfirm>
              </>
            ),
          },
        ]}
      />
      <Modal title="新增媒体" open={open} onOk={() => void submit()} onCancel={() => setOpen(false)} okText="添加" destroyOnClose>
        <Form form={form} layout="vertical" initialValues={{ kind: 'gallery', licenseType: 'merchant_granted', sortOrder: 0 }}>
          <Form.Item label="类型" name="kind" rules={[{ required: true }]}>
            <Select options={[
              { value: 'cover', label: '封面' },
              { value: 'gallery', label: '相册' },
              { value: 'menu', label: '菜单' },
              { value: 'certificate', label: '证照图' },
            ]} />
          </Form.Item>
          <Form.Item label="图片 URL" name="url" rules={[{ required: true }]}>
            <Input placeholder="https://..." />
          </Form.Item>
          <Form.Item label="授权类型" name="licenseType" rules={[{ required: true }]}>
            <Select options={[
              { value: 'self_owned', label: '自有' },
              { value: 'merchant_granted', label: '商家授权' },
              { value: 'licensed', label: '已采购授权' },
              { value: 'public_domain', label: '公有领域' },
              { value: 'amap_poi', label: '高德 POI' },
            ]} />
          </Form.Item>
          <Form.Item label="授权凭证/协议号" name="licenseRef">
            <Input />
          </Form.Item>
          <Form.Item label="署名" name="attribution">
            <Input />
          </Form.Item>
          <Form.Item label="说明" name="captionZh">
            <Input />
          </Form.Item>
          <Form.Item label="排序" name="sortOrder">
            <InputNumber min={0} max={999} />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}

// ── 证照 ───────────────────────────────────────────────────────────────
export interface LicenseRow {
  id: string;
  license_type: string;
  license_no: string | null;
  issued_by: string | null;
  valid_from: string | null;
  valid_to: string | null;
  status: string;
}

export function LicensePanel(props: BaseProps & { items: LicenseRow[] }) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm();

  const submit = async (): Promise<void> => {
    const values = await form.validateFields();
    try {
      await post('/admin/merchants/' + props.merchantId + '/licenses', {
        licenseType: values.licenseType,
        licenseNo: values.licenseNo || undefined,
        issuedBy: values.issuedBy || undefined,
        validFrom: values.validFrom || undefined,
        validTo: values.validTo || undefined,
        fileUrl: values.fileUrl || undefined,
        status: values.status ?? 'pending',
      });
      message.success('已添加证照');
      setOpen(false);
      form.resetFields();
      props.onChanged();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '添加失败');
    }
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Button type="primary" size="small" onClick={() => setOpen(true)} data-testid="license-add">
        新增证照
      </Button>
      <Table
        size="small"
        rowKey="id"
        pagination={false}
        dataSource={props.items}
        columns={[
          { title: '类型', dataIndex: 'license_type' },
          { title: '证号', dataIndex: 'license_no', render: (v: string | null) => v ?? '—' },
          { title: '发证机关', dataIndex: 'issued_by', render: (v: string | null) => v ?? '—' },
          { title: '有效期', render: (_v, row) => (row.valid_from ?? '—') + ' ~ ' + (row.valid_to ?? '—') },
          { title: '状态', dataIndex: 'status', width: 90 },
          {
            title: '操作',
            width: 80,
            render: (_v, row) => (
              <Popconfirm
                title="删除该证照？"
                onConfirm={async () => {
                  await remove('/admin/merchants/' + props.merchantId + '/licenses/' + row.id);
                  message.success('已删除');
                  props.onChanged();
                }}
              >
                <Button size="small" danger>
                  删除
                </Button>
              </Popconfirm>
            ),
          },
        ]}
      />
      <Modal title="新增证照" open={open} onOk={() => void submit()} onCancel={() => setOpen(false)} okText="添加" destroyOnClose>
        <Form form={form} layout="vertical" initialValues={{ status: 'pending' }}>
          <Form.Item label="证照类型" name="licenseType" rules={[{ required: true }]}>
            <Select options={[
              { value: 'business_license', label: '营业执照' },
              { value: 'food_permit', label: '食品经营许可' },
              { value: 'fire_safety', label: '消防' },
              { value: 'alcohol', label: '酒类许可' },
              { value: 'other', label: '其他' },
            ]} />
          </Form.Item>
          <Form.Item label="证号" name="licenseNo">
            <Input />
          </Form.Item>
          <Form.Item label="发证机关" name="issuedBy">
            <Input />
          </Form.Item>
          <Form.Item label="生效日期" name="validFrom">
            <Input placeholder="2026-01-01" />
          </Form.Item>
          <Form.Item label="到期日期" name="validTo">
            <Input placeholder="2029-01-01" />
          </Form.Item>
          <Form.Item label="附件 URL" name="fileUrl">
            <Input placeholder="https://..." />
          </Form.Item>
          <Form.Item label="状态" name="status">
            <Select options={[
              { value: 'pending', label: '待核验' },
              { value: 'verified', label: '已核验' },
              { value: 'expired', label: '已过期' },
              { value: 'rejected', label: '已驳回' },
            ]} />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}

// ── 团购券 ─────────────────────────────────────────────────────────────
export interface DealRow {
  id: string;
  title_zh: string;
  price_fen: number;
  original_price_fen: number | null;
  valid_from: string | null;
  valid_to: string | null;
  status: string;
}

export function DealPanel(props: BaseProps & { items: DealRow[] }) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm();

  const submit = async (): Promise<void> => {
    const values = await form.validateFields();
    try {
      await post('/admin/merchants/' + props.merchantId + '/deals', {
        titleZh: values.titleZh,
        titleRu: values.titleRu || undefined,
        titleKk: values.titleKk || undefined,
        priceFen: Math.round(Number(values.priceYuan) * 100),
        originalPriceFen: values.originalPriceYuan ? Math.round(Number(values.originalPriceYuan) * 100) : undefined,
        validFrom: values.validFrom || undefined,
        validTo: values.validTo || undefined,
        terms: values.terms || undefined,
        status: values.status ?? 'draft',
      });
      message.success('已添加团购券');
      setOpen(false);
      form.resetFields();
      props.onChanged();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '添加失败');
    }
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Button type="primary" size="small" onClick={() => setOpen(true)} data-testid="deal-add">
        新增团购券
      </Button>
      <Table
        size="small"
        rowKey="id"
        pagination={false}
        dataSource={props.items}
        columns={[
          { title: '标题', dataIndex: 'title_zh' },
          { title: '价格', dataIndex: 'price_fen', render: (v: number) => yuan(v) },
          { title: '原价', dataIndex: 'original_price_fen', render: (v: number | null) => yuan(v) },
          { title: '有效期', render: (_v, row) => (row.valid_from ?? '—') + ' ~ ' + (row.valid_to ?? '—') },
          { title: '状态', dataIndex: 'status', width: 90 },
          {
            title: '操作',
            width: 80,
            render: (_v, row) => (
              <Popconfirm
                title="删除该团购券？"
                onConfirm={async () => {
                  await remove('/admin/merchants/' + props.merchantId + '/deals/' + row.id);
                  message.success('已删除');
                  props.onChanged();
                }}
              >
                <Button size="small" danger>
                  删除
                </Button>
              </Popconfirm>
            ),
          },
        ]}
      />
      <Modal title="新增团购券" open={open} onOk={() => void submit()} onCancel={() => setOpen(false)} okText="添加" destroyOnClose>
        <Form form={form} layout="vertical" initialValues={{ status: 'draft' }}>
          <Form.Item label="标题（中文）" name="titleZh" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item label="标题（俄语）" name="titleRu">
            <Input />
          </Form.Item>
          <Form.Item label="标题（哈语）" name="titleKk">
            <Input />
          </Form.Item>
          <Form.Item label="价格（元）" name="priceYuan" rules={[{ required: true }]}>
            <InputNumber min={0} step={1} style={{ width: 160 }} />
          </Form.Item>
          <Form.Item label="原价（元）" name="originalPriceYuan">
            <InputNumber min={0} step={1} style={{ width: 160 }} />
          </Form.Item>
          <Form.Item label="生效日期" name="validFrom">
            <Input placeholder="2026-01-01" />
          </Form.Item>
          <Form.Item label="到期日期" name="validTo">
            <Input placeholder="2026-12-31" />
          </Form.Item>
          <Form.Item label="使用说明" name="terms">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item label="状态" name="status">
            <Select options={[
              { value: 'draft', label: '草稿' },
              { value: 'active', label: '生效' },
              { value: 'expired', label: '已过期' },
              { value: 'archived', label: '已归档' },
            ]} />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}

// ── 推荐项 ─────────────────────────────────────────────────────────────
export interface HighlightRow {
  id: string;
  kind: string;
  name_zh: string;
  price_fen: number | null;
}

export function HighlightPanel(props: BaseProps & { items: HighlightRow[] }) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm();

  const submit = async (): Promise<void> => {
    const values = await form.validateFields();
    try {
      await post('/admin/merchants/' + props.merchantId + '/highlights', {
        kind: values.kind,
        nameZh: values.nameZh,
        nameRu: values.nameRu || undefined,
        nameKk: values.nameKk || undefined,
        priceFen: values.priceYuan ? Math.round(Number(values.priceYuan) * 100) : undefined,
        sortOrder: values.sortOrder ?? 0,
      });
      message.success('已添加推荐项');
      setOpen(false);
      form.resetFields();
      props.onChanged();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '添加失败');
    }
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Button type="primary" size="small" onClick={() => setOpen(true)} data-testid="highlight-add">
        新增推荐项
      </Button>
      <Table
        size="small"
        rowKey="id"
        pagination={false}
        dataSource={props.items}
        columns={[
          { title: '类型', dataIndex: 'kind', width: 100 },
          { title: '名称', dataIndex: 'name_zh' },
          { title: '价格', dataIndex: 'price_fen', render: (v: number | null) => yuan(v) },
          {
            title: '操作',
            width: 80,
            render: (_v, row) => (
              <Popconfirm
                title="删除该推荐项？"
                onConfirm={async () => {
                  await remove('/admin/merchants/' + props.merchantId + '/highlights/' + row.id);
                  message.success('已删除');
                  props.onChanged();
                }}
              >
                <Button size="small" danger>
                  删除
                </Button>
              </Popconfirm>
            ),
          },
        ]}
      />
      <Modal title="新增推荐项" open={open} onOk={() => void submit()} onCancel={() => setOpen(false)} okText="添加" destroyOnClose>
        <Form form={form} layout="vertical" initialValues={{ kind: 'dish', sortOrder: 0 }}>
          <Form.Item label="类型" name="kind" rules={[{ required: true }]}>
            <Select options={[
              { value: 'dish', label: '招牌菜' },
              { value: 'service', label: '服务项' },
              { value: 'feature', label: '特色' },
            ]} />
          </Form.Item>
          <Form.Item label="名称（中文）" name="nameZh" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item label="名称（俄语）" name="nameRu">
            <Input />
          </Form.Item>
          <Form.Item label="名称（哈语）" name="nameKk">
            <Input />
          </Form.Item>
          <Form.Item label="价格（元）" name="priceYuan">
            <InputNumber min={0} step={1} style={{ width: 160 }} />
          </Form.Item>
          <Form.Item label="排序" name="sortOrder">
            <InputNumber min={0} max={999} />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
