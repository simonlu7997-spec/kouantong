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
  Table,
  Tag,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { useAsync } from '../lib/use-async.ts';
import { formatFen } from '../lib/format.ts';

interface MenuCategory {
  categoryId: string;
  nameZh: string;
  sortOrder: number;
  status: string;
  version: number;
}

interface OfferingTranslation {
  locale: string;
  name: string;
  description: string | null;
}

interface OfferingRow {
  offeringId: string;
  offeringType: string;
  name: string;
  description: string | null;
  priceFen: number | null;
  status: string;
  sortOrder: number;
  categoryId: string | null;
  translations: OfferingTranslation[];
}

const TYPE_OPTIONS = [
  { value: 'menu_item', label: '菜品' },
  { value: 'leisure_service', label: '休闲服务' },
];

export function MerchantOfferingsPage() {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [categoryForm] = Form.useForm();
  const [editing, setEditing] = useState<OfferingRow | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>('');

  const categories = useAsync(() => apiFetch<{ items: MenuCategory[] }>('/merchant/menu-categories'), []);
  const offerings = useAsync(
    () =>
      apiFetch<{ items: OfferingRow[] }>(
        '/merchant/offerings' + (categoryFilter ? '?categoryId=' + categoryFilter : ''),
      ),
    [categoryFilter],
  );

  const categoryName = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of categories.data?.items ?? []) map.set(row.categoryId, row.nameZh);
    return map;
  }, [categories.data]);

  const openCreate = (): void => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ type: 'menu_item', status: 'active', sortOrder: 0, priceYuan: null });
    setModalOpen(true);
  };

  const openEdit = (row: OfferingRow): void => {
    setEditing(row);
    const zh = row.translations.find((item) => item.locale === 'zh-CN');
    const ru = row.translations.find((item) => item.locale === 'ru-RU');
    const kk = row.translations.find((item) => item.locale === 'kk-KZ');
    form.setFieldsValue({
      type: row.offeringType,
      nameZh: zh?.name ?? row.name,
      nameRu: ru?.name ?? '',
      nameKk: kk?.name ?? '',
      priceYuan: row.priceFen === null ? null : row.priceFen / 100,
      categoryId: row.categoryId ?? undefined,
      sortOrder: row.sortOrder,
      status: row.status,
    });
    setModalOpen(true);
  };

  const submit = async (): Promise<void> => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const translations = [
        { locale: 'zh-CN', name: values.nameZh, description: null },
        ...(values.nameRu ? [{ locale: 'ru-RU', name: values.nameRu, description: null }] : []),
        ...(values.nameKk ? [{ locale: 'kk-KZ', name: values.nameKk, description: null }] : []),
      ];
      const body = {
        type: values.type,
        nameZh: values.nameZh,
        priceFen:
          values.priceYuan === null || values.priceYuan === undefined
            ? null
            : Math.round(Number(values.priceYuan) * 100),
        attributes: {},
        translations,
        status: values.status ?? 'active',
        sortOrder: Number(values.sortOrder ?? 0),
        menuCategoryId: values.categoryId ?? null,
      };
      if (editing) {
        await apiFetch('/merchant/offerings/' + editing.offeringId, {
          method: 'PUT',
          headers: withIdempotency(),
          body,
        });
        message.success('已更新');
      } else {
        await apiFetch('/merchant/offerings', {
          method: 'POST',
          headers: withIdempotency(),
          body,
        });
        message.success('已创建');
      }
      setModalOpen(false);
      offerings.reload();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '保存失败');
    } finally {
      setSubmitting(false);
    }
  };

  const archive = async (row: OfferingRow): Promise<void> => {
    try {
      await apiFetch('/merchant/offerings/' + row.offeringId, { method: 'DELETE' });
      message.success('已归档');
      offerings.reload();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '归档失败');
    }
  };

  const createCategory = async (): Promise<void> => {
    const values = await categoryForm.validateFields();
    try {
      await apiFetch('/merchant/menu-categories', {
        method: 'POST',
        headers: withIdempotency(),
        body: { nameZh: values.nameZh, sortOrder: Number(values.sortOrder ?? 0) },
      });
      message.success('分类已创建');
      setCategoryModalOpen(false);
      categoryForm.resetFields();
      categories.reload();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '创建分类失败');
    }
  };

  const archiveCategory = async (row: MenuCategory): Promise<void> => {
    try {
      await apiFetch('/merchant/menu-categories/' + row.categoryId, { method: 'DELETE' });
      message.success('分类已归档');
      categories.reload();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '归档分类失败');
    }
  };

  const columns: TableColumnsType<OfferingRow> = [
    { title: '名称', dataIndex: 'name', width: 220 },
    {
      title: '分类',
      dataIndex: 'categoryId',
      width: 150,
      render: (value: string | null) => (value ? categoryName.get(value) ?? '—' : '未分类'),
    },
    {
      title: '价格',
      dataIndex: 'priceFen',
      width: 120,
      render: (value: number | null) => (value === null ? '面议' : formatFen(value)),
    },
    { title: '排序', dataIndex: 'sortOrder', width: 80 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value: string) => (
        <Tag color={value === 'active' ? 'green' : value === 'archived' ? 'default' : 'gold'}>
          {value === 'active' ? '在售' : value === 'archived' ? '已归档' : value}
        </Tag>
      ),
    },
    {
      title: '操作',
      width: 170,
      render: (_value, row) => (
        <Space>
          <Button size="small" onClick={() => openEdit(row)} data-testid="offering-edit">编辑</Button>
          <Popconfirm title="归档后前台不再展示" onConfirm={() => void archive(row)}>
            <Button size="small" danger disabled={row.status === 'archived'} data-testid="offering-archive">归档</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div className="ktt-admin-page" data-testid="merchant-offerings-page">
      <Typography.Title level={4}>菜单 / 服务</Typography.Title>
      <Typography.Paragraph type="secondary">
        仅做展示：不含券、团购、支付或下单。价格为空时前台显示「价格面议」。
      </Typography.Paragraph>

      <Card size="small" style={{ marginBottom: 12 }} title="分类">
        <Space wrap>
          <Button size="small" onClick={() => { setCategoryModalOpen(true); categoryForm.setFieldsValue({ sortOrder: 0 }); }} data-testid="menu-category-create">
            新建分类
          </Button>
          {(categories.data?.items ?? []).map((row) => (
            <Tag
              key={row.categoryId}
              closable={row.status !== 'archived'}
              onClose={(event) => { event.preventDefault(); void archiveCategory(row); }}
            >
              {row.nameZh}
            </Tag>
          ))}
        </Space>
      </Card>

      <Card size="small">
        <Space style={{ marginBottom: 12 }}>
          <Select
            allowClear
            placeholder="按分类筛选"
            style={{ width: 200 }}
            value={categoryFilter || undefined}
            onChange={(value) => setCategoryFilter(value ?? '')}
            options={(categories.data?.items ?? []).map((row) => ({ value: row.categoryId, label: row.nameZh }))}
          />
          <Button type="primary" onClick={openCreate} data-testid="offering-create">新建商品 / 服务</Button>
        </Space>
        {offerings.error ? <Typography.Paragraph type="danger">{offerings.error}</Typography.Paragraph> : null}
        <Table<OfferingRow>
          rowKey="offeringId"
          loading={offerings.loading}
          columns={columns}
          dataSource={offerings.data?.items ?? []}
          pagination={false}
        />
      </Card>

      <Modal
        open={modalOpen}
        title={editing ? '编辑商品 / 服务' : '新建商品 / 服务'}
        onCancel={() => setModalOpen(false)}
        onOk={() => void submit()}
        confirmLoading={submitting}
        destroyOnClose
      >
        <Form form={form} layout="vertical">
          <Form.Item name="type" label="类型" rules={[{ required: true }]}>
            <Select options={TYPE_OPTIONS} />
          </Form.Item>
          <Form.Item name="nameZh" label="中文名称" rules={[{ required: true, message: '请输入中文名称' }]}>
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item name="nameRu" label="俄语名称（可空）">
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item name="nameKk" label="哈萨克语名称（可空）">
            <Input maxLength={200} />
          </Form.Item>
          <Space size="large">
            <Form.Item name="priceYuan" label="价格（元，可空=面议）">
              <InputNumber min={0} style={{ width: 150 }} />
            </Form.Item>
            <Form.Item name="sortOrder" label="排序">
              <InputNumber min={0} max={9999} style={{ width: 110 }} />
            </Form.Item>
          </Space>
          <Form.Item name="categoryId" label="分类（可空）">
            <Select
              allowClear
              options={(categories.data?.items ?? [])
                .filter((row) => row.status !== 'archived')
                .map((row) => ({ value: row.categoryId, label: row.nameZh }))}
            />
          </Form.Item>
          <Form.Item name="status" label="状态">
            <Select options={[{ value: 'active', label: '在售' }, { value: 'suspended', label: '暂停' }]} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={categoryModalOpen}
        title="新建分类"
        onCancel={() => setCategoryModalOpen(false)}
        onOk={() => void createCategory()}
        okText="创建"
        destroyOnClose
      >
        <Form form={categoryForm} layout="vertical">
          <Form.Item name="nameZh" label="分类名称" rules={[{ required: true, message: '请输入分类名称' }]}>
            <Input maxLength={40} />
          </Form.Item>
          <Form.Item name="sortOrder" label="排序">
            <InputNumber min={0} max={9999} style={{ width: 120 }} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
