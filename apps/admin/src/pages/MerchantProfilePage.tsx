import { useState } from 'react';
import { App, Button, Card, Descriptions, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { RECORD_STATUS_LABEL, statusLabel } from '../lib/constants.ts';
import { formatFen } from '../lib/format.ts';
import { useAsync } from '../lib/use-async.ts';
import { useSession } from '../app/session.tsx';
import { hasPermission } from '../lib/rbac.ts';
import { useMerchantCategory } from '../lib/merchant-category.ts';
import {
  defaultOfferingType,
  offeringAttributesFromForm,
  offeringCategoryOf,
  offeringNoun,
  offeringSectionTitle,
} from '../lib/offering-form.ts';

interface ProfileData {
  merchant: {
    merchantId: string;
    category: string;
    displayName: string;
    addressText: string;
    contactPhoneMasked: string | null;
    status: string;
    verificationStatus: string;
    version: number;
  };
  translations: Array<{ locale: string; displayName: string; summary: string; addressText: string; notices: string | null }>;
  subscription: { planCode: string; startsAt: string; endsAt: string; status: string } | null;
}

interface OfferingRow {
  offeringId: string;
  offeringType: string;
  name: string;
  priceFen: number | null;
  status: string;
  /** B 项：菜品分类 / 图片等先放 attributes（不迁移）。 */
  attributes?: Record<string, unknown> | null;
  sortOrder?: number;
  /** C1：所属分类（新模型）；null = 未分类/老数据。 */
  menuCategoryId?: string | null;
}

/** C1：菜单/服务分类。 */
interface CategoryRow {
  categoryId: string;
  nameZh: string;
  sortOrder: number;
  status: string;
  version: number;
}

const OFFERING_STATUS = Object.entries(RECORD_STATUS_LABEL).map(([value, label]) => ({ value, label }));

export function MerchantProfilePage() {
  const { user } = useSession();
  const { message } = App.useApp();
  const canWrite = user ? hasPermission(user.role, 'merchant.profile.write') : false;
  const canWriteOffering = user ? hasPermission(user.role, 'merchant.offering.write') : false;
  const [offeringOpen, setOfferingOpen] = useState(false);
  const [form] = Form.useForm();
  // B 项：按商家类别调整文案与默认服务项类型。
  const merchantCategory = useMerchantCategory(user);

  const { data, error, loading } = useAsync(() => apiFetch<ProfileData>('/merchant/profile'), []);
  const offerings = useAsync(
    () =>
      data?.merchant.merchantId
        ? apiFetch<{ offerings: OfferingRow[] }>('/merchants/' + data.merchant.merchantId + '?locale=zh-CN')
        : Promise.resolve({ offerings: [] }),
    [data?.merchant.merchantId],
  );

  // C1：分类列表（新建/归档后 reload）。
  const categories = useAsync(
    () =>
      user?.merchantId
        ? apiFetch<{ items: CategoryRow[] }>('/merchant/menu-categories')
        : Promise.resolve({ items: [] as CategoryRow[] }),
    [user?.merchantId],
  );
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [categoryForm] = Form.useForm();

  const submitCategory = async () => {
    const values = await categoryForm.validateFields();
    await apiFetch('/merchant/menu-categories', {
      method: 'POST',
      headers: withIdempotency(),
      body: { nameZh: values.nameZh },
    });
    message.success('分类已创建');
    setCategoryOpen(false);
    categoryForm.resetFields();
    categories.reload();
  };

  const archiveCategory = async (categoryId: string) => {
    try {
      await apiFetch('/merchant/menu-categories/' + categoryId, { method: 'DELETE' });
      message.success('分类已归档');
      categories.reload();
      offerings.reload();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '归档失败');
    }
  };

  const submitOffering = async () => {
    const values = await form.validateFields();
    const selectedCategoryName =
      (categories.data?.items ?? []).find((item) => item.categoryId === values.menuCategoryId)?.nameZh ?? null;
    await apiFetch('/merchant/offerings', {
      method: 'POST',
      headers: withIdempotency(),
      body: {
        type: values.type,
        nameZh: values.nameZh,
        priceFen: values.priceFen === undefined || values.priceFen === null ? null : Math.round(Number(values.priceFen) * 100),
        attributes: {
          ...offeringAttributesFromForm(values),
          // 兼容 H5 旧展示（读 attributes.menuCategory）；新代码以 menuCategoryId 为准。
          ...(selectedCategoryName ? { menuCategory: selectedCategoryName } : {}),
        },
        menuCategoryId: values.menuCategoryId ?? null,
        ...(values.sortOrder !== undefined && values.sortOrder !== null ? { sortOrder: Number(values.sortOrder) } : {}),
        translations: [{ locale: 'zh-CN', name: values.nameZh, description: null }],
        status: values.status,
      },
    });
    message.success('Offering 已创建');
    setOfferingOpen(false);
    form.resetFields();
    offerings.reload();
  };

  // 软删除：后端把 status 置 archived，行与三语内容保留，供历史订单与审计追溯。
  const archiveOffering = async (offeringId: string) => {
    try {
      await apiFetch('/merchant/offerings/' + offeringId, { method: 'DELETE' });
      message.success('Offering 已删除');
      offerings.reload();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '删除失败');
    }
  };

  const columns: TableColumnsType<OfferingRow> = [
    { title: '名称', dataIndex: 'name' },
    { title: '类型', dataIndex: 'offeringType', width: 140 },
    {
      title: '分类',
      width: 130,
      render: (_, row) => {
        const byId = (categories.data?.items ?? []).find(
          (item) => item.categoryId === row.menuCategoryId,
        );
        return byId?.nameZh ?? offeringCategoryOf(row.attributes) ?? '—';
      },
    },
    { title: '排序', dataIndex: 'sortOrder', width: 80, render: (value: number | undefined) => value ?? '—' },
    { title: '价格', dataIndex: 'priceFen', width: 120, render: (value: number | null) => formatFen(value) },
    { title: '状态', dataIndex: 'status', width: 110, render: (value: string) => <Tag>{statusLabel(RECORD_STATUS_LABEL, value)}</Tag> },
    {
      title: '操作',
      width: 100,
      render: (_, row) =>
        !canWriteOffering ? (
          <span style={{ color: '#999' }}>—</span>
        ) : row.status === 'archived' ? (
          <span style={{ color: '#999' }}>已删除</span>
        ) : (
          <Popconfirm
            title="删除该 Offering？"
            description="删除后前台不再展示，历史订单与审计记录保留。"
            onConfirm={() => void archiveOffering(row.offeringId)}
            okText="删除"
            cancelText="取消"
          >
            <Button size="small" danger type="link" data-testid="offering-delete">
              删除
            </Button>
          </Popconfirm>
        ),
    },
  ];

  return (
    <div className="ktt-admin-page" data-testid="merchant-profile-page">
      <Typography.Title level={4}>商家资料</Typography.Title>
      {error ? <Typography.Paragraph type="danger" data-testid="page-error">{error}</Typography.Paragraph> : null}
      <Card loading={loading} style={{ marginBottom: 16 }}>
        {data ? (
          <Descriptions column={2} size="small" bordered>
            <Descriptions.Item label="名称">{data.merchant.displayName}</Descriptions.Item>
            <Descriptions.Item label="分类">{data.merchant.category}</Descriptions.Item>
            <Descriptions.Item label="状态">{statusLabel(RECORD_STATUS_LABEL, data.merchant.status)}</Descriptions.Item>
            <Descriptions.Item label="审核">{statusLabel(RECORD_STATUS_LABEL, data.merchant.verificationStatus)}</Descriptions.Item>
            <Descriptions.Item label="联系电话">{data.merchant.contactPhoneMasked ?? '—'}</Descriptions.Item>
            <Descriptions.Item label="订阅">
              {data.subscription ? data.subscription.planCode + ' / ' + data.subscription.status : '无'}
            </Descriptions.Item>
            <Descriptions.Item label="三语内容" span={2}>
              {data.translations.map((entry) => entry.locale + '：' + entry.displayName).join('；') || '—'}
            </Descriptions.Item>
          </Descriptions>
        ) : null}
        {!canWrite ? <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>当前角色为只读（merchant_staff 无 merchant.profile.write）。</Typography.Paragraph> : null}
      </Card>

      <Card
        title={merchantCategory === 'restaurant' ? '菜品分类' : '服务分类'}
        loading={categories.loading}
        style={{ marginBottom: 16 }}
        extra={
          canWriteOffering ? (
            <Button data-testid="category-create" onClick={() => setCategoryOpen(true)}>
              新建分类
            </Button>
          ) : null
        }
      >
        <Table<CategoryRow>
          rowKey="categoryId"
          size="small"
          pagination={false}
          dataSource={(categories.data?.items ?? []).filter((item) => item.status !== 'archived')}
          columns={[
            { title: '名称', dataIndex: 'nameZh' },
            { title: '排序', dataIndex: 'sortOrder', width: 80 },
            {
              title: '状态',
              dataIndex: 'status',
              width: 100,
              render: (value: string) => <Tag>{statusLabel(RECORD_STATUS_LABEL, value)}</Tag>,
            },
            {
              title: '操作',
              width: 90,
              render: (_, row) =>
                canWriteOffering ? (
                  <Popconfirm
                    title="归档该分类？"
                    description="归档后不再出现在下拉中，已关联的服务项保留。"
                    onConfirm={() => void archiveCategory(row.categoryId)}
                  >
                    <Button size="small" danger>归档</Button>
                  </Popconfirm>
                ) : (
                  <span style={{ color: '#999' }}>—</span>
                ),
            },
          ]}
        />
      </Card>

      <Modal
        title="新建分类"
        open={categoryOpen}
        onOk={() => void submitCategory()}
        onCancel={() => setCategoryOpen(false)}
        okText="创建"
        destroyOnClose
      >
        <Form form={categoryForm} layout="vertical">
          <Form.Item
            label="分类名称"
            name="nameZh"
            rules={[{ required: true, message: '请输入分类名称' }, { max: 40, message: '最多 40 个字符' }]}
          >
            <Input data-testid="category-name" />
          </Form.Item>
        </Form>
      </Modal>
      <Card
        title={offeringSectionTitle(merchantCategory)}
        loading={offerings.loading}
        extra={
          canWriteOffering ? (
            <Button type="primary" data-testid="offering-create" onClick={() => setOfferingOpen(true)}>
              新建{offeringNoun(merchantCategory)}
            </Button>
          ) : null
        }
      >
        <Table<OfferingRow> rowKey="offeringId" size="small" columns={columns} dataSource={offerings.data?.offerings ?? []} pagination={false} />
      </Card>

      <Modal
        title={'新建' + offeringNoun(merchantCategory)}
        open={offeringOpen}
        onOk={() => void submitOffering()}
        onCancel={() => setOfferingOpen(false)}
        okText="创建"
        destroyOnClose
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ type: defaultOfferingType(merchantCategory), status: 'active' }}
        >
          <Form.Item label="类型" name="type" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'menu_item', label: '菜单项' },
                { value: 'leisure_service', label: '休闲服务' },
                { value: 'hotel_service', label: '酒店服务' },
              ]}
            />
          </Form.Item>
          <Form.Item label="中文名称" name="nameZh" rules={[{ required: true }]}>
            <Input data-testid="offering-name" />
          </Form.Item>
          <Form.Item label="分类" name="menuCategoryId" extra="可选：可在上方「分类管理」里新建">
            <Select
              allowClear
              options={(categories.data?.items ?? [])
                .filter((item) => item.status !== 'archived')
                .map((item) => ({ value: item.categoryId, label: item.nameZh }))}
              placeholder="选择分类"
              data-testid="offering-category"
            />
          </Form.Item>
          <Form.Item label="排序" name="sortOrder" extra="数字越小越靠前（可选）">
            <InputNumber min={0} max={9999} style={{ width: '100%' }} data-testid="offering-sort" />
          </Form.Item>
          <Form.Item label="图片地址" name="imageUrl" extra="https 图片直链（可选）">
            <Input maxLength={500} data-testid="offering-image" />
          </Form.Item>
          <Form.Item label="价格（元）" name="priceFen">
            <Input type="number" />
          </Form.Item>
          <Form.Item label="状态" name="status">
            <Select options={OFFERING_STATUS} />
          </Form.Item>
        </Form>
        <Space />
      </Modal>
    </div>
  );
}
