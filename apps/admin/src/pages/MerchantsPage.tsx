import { useMemo, useState } from 'react';
import {
  App,
  Button,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  TreeSelect,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { RECORD_STATUS_LABEL, statusLabel } from '../lib/constants.ts';
import { useAsync } from '../lib/use-async.ts';
import { MerchantDetailDrawer } from './MerchantDetailDrawer.tsx';
import { buildCategoryPath } from '../lib/category-path.ts';

interface MerchantRow {
  merchantId: string;
  category: string;
  categoryCode?: string | null;
  displayName: string;
  summary: string;
  addressText: string;
  subscriptionPlan: string | null;
  version?: number;
  status?: string;
  verificationStatus?: string;
}

interface MerchantListData {
  items: MerchantRow[];
  nextCursor: string | null;
}

interface CategoryRow {
  code: string;
  level: number;
  parentCode: string | null;
  nameZh: string;
}

interface CategoryTreeNode {
  title: string;
  value: string;
  children?: CategoryTreeNode[];
}

/** 扁平三级类目 → antd TreeSelect 树。 */
function buildCategoryTree(items: CategoryRow[]): CategoryTreeNode[] {
  const byParent = new Map<string | null, CategoryRow[]>();
  for (const item of items) {
    const list = byParent.get(item.parentCode) ?? [];
    list.push(item);
    byParent.set(item.parentCode, list);
  }
  const build = (parent: string | null): CategoryTreeNode[] =>
    (byParent.get(parent) ?? [])
      .slice()
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((item) => {
        const children = build(item.code);
        return { title: item.nameZh, value: item.code, ...(children.length > 0 ? { children } : {}) };
      });
  return build(null);
}

const STATUS_OPTIONS = Object.entries(RECORD_STATUS_LABEL).map(([value, label]) => ({ value, label }));
/**
 * 编辑弹窗的状态选项：刻意去掉 archived。
 * 归档必须走专用按钮并填写原因（写入审计）；若允许在编辑里直接选 archived，
 * 就等于留了一条不留痕的归档路径。已归档的商家仍可在编辑里改回 active 恢复。
 */
const EDIT_STATUS_OPTIONS = STATUS_OPTIONS.filter((option) => option.value !== 'archived');
const LOCALES = ['zh-CN', 'ru-RU', 'kk-KZ'];

export function MerchantsPage() {
  const { message } = App.useApp();
  const [categoryCode, setCategoryCode] = useState<string | undefined>(undefined);
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([]);
  const PAGE_SIZE = 50;
  const [status, setStatus] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [profileId, setProfileId] = useState<string | null>(null);
  /** 抽屉打开时定位的分组：查看=overview，编辑=edit。 */
  const [profileTab, setProfileTab] = useState<string>('overview');
  const openProfile = (merchantId: string, tab: string): void => {
    setProfileTab(tab);
    setProfileId(merchantId);
  };
  const [editing, setEditing] = useState<MerchantRow | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<MerchantRow | null>(null);
  const [archiveReason, setArchiveReason] = useState('');
  const [archiving, setArchiving] = useState(false);
  const [form] = Form.useForm();
  /** 当前编辑的商家是否处于归档态：归档态只允许恢复，不允许顺带改资料。 */
  const isRestoring = editing?.status === 'archived';
  const editStatusOptions = useMemo(() => {
    // 归档商家只能走「恢复」：后端也会拒绝携带 status 之外字段的请求。
    if (editing?.status === 'archived') {
      return EDIT_STATUS_OPTIONS.filter((option) => option.value === 'active');
    }
    return EDIT_STATUS_OPTIONS;
  }, [editing?.status]);

  const [translating, setTranslating] = useState(false);

  /**
   * 一键翻译（ARCH_SPEC v1.0.8 / 任务 27）：中文 → ru-RU / kk-KZ。
   * 仅把译文**回填到表单**供人工校对，不落库；失败显式提示（服务端缺 Key 时返回 KTT_2401）。
   */
  const translateForForm = async () => {
    const values = form.getFieldsValue() as { displayName?: string; addressText?: string };
    const displayName = typeof values.displayName === 'string' ? values.displayName.trim() : '';
    if (displayName.length === 0) {
      message.warning('请先填写中文展示名称，再点一键翻译');
      return;
    }
    setTranslating(true);
    try {
      const data = await apiFetch<{
        translations: Record<string, { displayName?: string; summary?: string; addressText?: string }>;
      }>('/admin/translations', {
        method: 'POST',
        body: {
          fields: {
            displayName,
            ...(typeof values.addressText === 'string' && values.addressText.trim().length > 0
              ? { addressText: values.addressText.trim() }
              : {}),
          },
          targetLocales: ['ru-RU', 'kk-KZ'],
          sourceLocale: 'zh-CN',
        },
      });
      const ru = data.translations['ru-RU']?.displayName;
      const kk = data.translations['kk-KZ']?.displayName;
      form.setFieldsValue({
        ...(ru ? { 'displayName_ru-RU': ru } : {}),
        ...(kk ? { 'displayName_kk-KZ': kk } : {}),
      });
      message.success('已生成俄语 / 哈语展示名称，请校对后保存');
    } catch {
      message.error('翻译失败：翻译服务不可用或未配置，请稍后重试');
    } finally {
      setTranslating(false);
    }
  };

  const categories = useAsync(
    () => apiFetch<{ items: CategoryRow[] }>('/admin/merchant-categories'),
    [],
  );
  const categoryTree = useMemo(() => buildCategoryTree(categories.data?.items ?? []), [categories.data]);
  const categoryPath = useMemo(() => buildCategoryPath(categories.data?.items ?? []), [categories.data]);

  const { data, error, loading, reload } = useAsync(
    () =>
      apiFetch<MerchantListData>(
        '/admin/merchants?' +
          new URLSearchParams(
            Object.entries({
              categoryCode,
              status,
              query: query || undefined,
              cursor: cursor ?? undefined,
              pageSize: String(PAGE_SIZE),
            }).filter(([, v]) => Boolean(v)) as [string, string][],
          ).toString(),
      ),
    [categoryCode, status, query, cursor],
  );

  const goNextPage = (): void => {
    if (!data?.nextCursor) return;
    setCursorStack((stack) => [...stack, cursor]);
    setCursor(data.nextCursor);
  };
  const goPrevPage = (): void => {
    setCursorStack((stack) => {
      if (stack.length === 0) return stack;
      setCursor(stack[stack.length - 1] ?? null);
      return stack.slice(0, -1);
    });
  };

  const submitCreate = async () => {
    const values = await form.validateFields();
    const adminUsername = String(values.adminUsername ?? '').trim();
    const adminPassword = String(values.adminPassword ?? '');
    const translations = LOCALES.map((locale) => ({
      locale,
      displayName: values['displayName_' + locale] || values.displayName || '',
      summary: values['summary_' + locale] ?? '',
      addressText: values.addressText,
      notices: null,
    })).filter((entry) => entry.displayName);
    await apiFetch('/admin/merchants', {
      method: 'POST',
      headers: withIdempotency(),
      body: {
        categoryCode: values.categoryCode,
        legalName: values.legalName,
        displayName: values.displayName,
        addressText: values.addressText,
        contactPhone: values.contactPhone || undefined,
        halal: Boolean(values.halal),
        translations,
        // A 项：不给商户建号，商户根本登不进来（此前只能靠 seed/接口造账号）。
        // 账号口令为非必填；两者都填才提交，后端在同一次创建里落 staff 行。
        ...(adminUsername && adminPassword
          ? {
              initialStaff: {
                username: adminUsername,
                password: adminPassword,
                displayName: values.displayName + ' 管理员',
                // 契约要求必填：商家首个账号固定为 merchant_admin（可管服务项/房态）。
                role: 'merchant_admin',
              },
            }
          : {}),
      },
    });
    message.success(adminUsername ? '商家与管理员账号已创建' : '商家已创建');
    setCreateOpen(false);
    form.resetFields();
    reload();
  };

  const submitEdit = async () => {
    if (!editing) return;
    const values = await form.validateFields();
    try {
      const restoring = editing.status === 'archived';
      await apiFetch('/admin/merchants/' + editing.merchantId, {
        method: 'PATCH',
        headers: withIdempotency(),
        // 归档商家只允许恢复：后端会拒绝除 status/version 外的字段，这里就不再发送。
        body: restoring
          ? { status: values.status, version: editing.version ?? 1 }
          : {
              displayName: values.displayName,
              addressText: values.addressText,
              status: values.status,
              version: editing.version ?? 1,
            },
      });
      message.success('商家已更新');
      setEditing(null);
      form.resetFields();
      reload();
    } catch (cause) {
      // 之前没有 catch：PATCH 失败（最常见是乐观锁版本过期 KTT_1005）
      // 会变成未捕获的 rejection，界面毫无反应，看起来就是「点保存没反应」。
      const code = (cause as { code?: string } | null)?.code;
      message.error(
        code === 'KTT_1005'
          ? '该商家已被他人修改，请关闭弹窗、刷新列表后重试'
          : cause instanceof Error
            ? cause.message
            : '保存失败，请重试',
      );
      console.error('[merchant-edit] failed', code, cause);
    }
  };

  /** 归档：必须写明原因（后端 adminMerchantDeleteInputSchema 要求 1–500 字），原因写入审计。 */
  const archive = async () => {
    if (!archiveTarget) return;
    const reason = archiveReason.trim();
    if (reason.length === 0) {
      message.warning('请填写归档原因');
      return;
    }
    setArchiving(true);
    try {
      await apiFetch('/admin/merchants/' + archiveTarget.merchantId, {
        method: 'DELETE',
        body: { reason },
      });
      message.success('商家已归档');
      setArchiveTarget(null);
      setArchiveReason('');
      reload();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '归档失败');
    } finally {
      setArchiving(false);
    }
  };

  const columns: TableColumnsType<MerchantRow> = [
    { title: '名称', dataIndex: 'displayName', render: (value: string, row) => (
      <Button type="link" data-testid={'merchant-open-' + row.merchantId} onClick={() => openProfile(row.merchantId, 'overview')} style={{ padding: 0 }}>
        {value}
      </Button>
    ) },
    {
      title: '类目',
      dataIndex: 'categoryCode',
      width: 220,
      render: (value: string | null) => (value ? categoryPath(value) : <Tag>未归类</Tag>),
    },
    { title: '状态', dataIndex: 'status', width: 120, render: (value: string | undefined) => (value ? <Tag>{statusLabel(RECORD_STATUS_LABEL, value)}</Tag> : '—') },
    { title: '订阅', dataIndex: 'subscriptionPlan', width: 140, render: (value: string | null) => value ?? '—' },
    {
      title: '操作',
      width: 180,
      render: (_value, row) => (
        <Space>
          <Button size="small" data-testid="merchant-view" onClick={() => openProfile(row.merchantId, 'overview')}>
            查看
          </Button>
          <Button
            size="small"
            data-testid="merchant-edit"
            onClick={() => {
              // 编辑与「查看 → 编辑档案」共用同一个档案组件，字段集天然一致。
              // 归档商家例外：公开详情接口对 archived 返回 404，抽屉打不开，
              // 所以只能走恢复弹窗（仅改状态）。
              if (row.status === 'archived') {
                setEditing(row);
                form.setFieldsValue({
                  displayName: row.displayName,
                  addressText: row.addressText,
                  status: 'active',
                });
                return;
              }
              openProfile(row.merchantId, 'edit');
            }}
          >
            编辑
          </Button>
          <Button
            size="small"
            danger
            data-testid="merchant-archive"
            onClick={() => {
              setArchiveTarget(row);
              setArchiveReason('');
            }}
          >
            归档
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <div className="ktt-admin-page" data-testid="merchants-page">
      <Typography.Title level={4}>商家库</Typography.Title>
      <div className="ktt-admin-toolbar">
        <TreeSelect
          data-testid="filter-category"
          aria-label="分类"
          allowClear
          treeDefaultExpandAll
          placeholder="三级类目"
          style={{ width: 220 }}
          treeData={categoryTree}
          value={categoryCode}
          onChange={(value: string | undefined) => {
            setCategoryCode(value);
            setCursor(null);
            setCursorStack([]);
          }}
        />
        <Select data-testid="filter-status" aria-label="状态" allowClear placeholder="状态" style={{ width: 140 }} options={STATUS_OPTIONS} value={status} onChange={setStatus} />
        <Input.Search data-testid="filter-query" placeholder="关键字" style={{ width: 220 }} onSearch={setQuery} />
        <Button type="primary" data-testid="merchant-create" onClick={() => setCreateOpen(true)}>
          新建商家
        </Button>
      </div>
      {error ? <Typography.Paragraph type="danger" data-testid="page-error">{error}</Typography.Paragraph> : null}
      <Table<MerchantRow>
        rowKey="merchantId"
        loading={loading}
        columns={columns}
        dataSource={data?.items ?? []}
        pagination={false}
        data-testid="merchant-table"
      />

      <MerchantDetailDrawer
        merchantId={profileId}
        initialTab={profileTab}
        onClose={() => setProfileId(null)}
        onMerchantSaved={reload}
      />

      <Space style={{ marginTop: 12 }} data-testid="merchant-pagination">
        <Button onClick={goPrevPage} disabled={cursorStack.length === 0}>
          上一页
        </Button>
        <Typography.Text type="secondary">第 {cursorStack.length + 1} 页</Typography.Text>
        <Button onClick={goNextPage} disabled={!data?.nextCursor}>
          下一页
        </Button>
      </Space>

      <Modal title="新建商家" open={createOpen} onOk={() => void submitCreate()} onCancel={() => setCreateOpen(false)} okText="创建" destroyOnClose>
        <Form form={form} layout="vertical">
          {/* 与商家库筛选器共用同一棵树：新建时就写入三级类目 code，
              否则列表显示「未归类」且按类目永远筛不到。 */}
          <Form.Item
            label="类目"
            name="categoryCode"
            rules={[{ required: true, message: '请选择类目' }]}
            extra="旧的四分类由系统按一级类目自动派生，无需另填"
          >
            <TreeSelect
              data-testid="merchant-create-category"
              treeDefaultExpandAll
              showSearch
              treeNodeFilterProp="title"
              treeData={categoryTree}
              placeholder="选择类目"
            />
          </Form.Item>
          <Form.Item label="法定名称" name="legalName" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item label="展示名称" name="displayName" rules={[{ required: true }]}>
            <Input data-testid="merchant-create-name" />
          </Form.Item>
          <Form.Item label="地址" name="addressText" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item
            label="联系电话"
            name="contactPhone"
            rules={[{ required: true, message: '请输入联系电话' }]}
          >
            <Input data-testid="merchant-create-contact-phone" />
          </Form.Item>
          <Typography.Text type="secondary">
            商家管理员账号（可选）：填了商家才能自助登录后台；口令至少 8 位。
          </Typography.Text>
          <Form.Item
            label="管理员账号"
            name="adminUsername"
            rules={[{ min: 3, message: '至少 3 个字符' }]}
          >
            <Input autoComplete="off" data-testid="merchant-create-admin-username" />
          </Form.Item>
          <Form.Item
            label="初始口令"
            name="adminPassword"
            dependencies={['adminUsername']}
            rules={[
              { min: 8, message: '至少 8 位' },
              ({ getFieldValue }) => ({
                validator(_rule, value) {
                  const username = String(getFieldValue('adminUsername') ?? '').trim();
                  if (username && !value) return Promise.reject(new Error('填了管理员账号就必须设初始口令'));
                  return Promise.resolve();
                },
              }),
            ]}
          >
            <Input.Password autoComplete="new-password" data-testid="merchant-create-admin-password" />
          </Form.Item>
          {/* 二次输入只做一致性校验，不进入提交体：后端只认 adminPassword。 */}
          <Form.Item
            label="确认初始口令"
            name="adminPasswordConfirm"
            dependencies={['adminPassword']}
            rules={[
              ({ getFieldValue }) => ({
                validator(_rule, value) {
                  const password = String(getFieldValue('adminPassword') ?? '');
                  // 管理员账号整段是可选的：没设口令时确认框也允许留空。
                  if (!password && !value) return Promise.resolve();
                  if (!value) return Promise.reject(new Error('请再次输入初始口令'));
                  if (value !== password) return Promise.reject(new Error('两次输入的初始口令不一致'));
                  return Promise.resolve();
                },
              }),
            ]}
          >
            <Input.Password
              autoComplete="new-password"
              data-testid="merchant-create-admin-password-confirm"
            />
          </Form.Item>
          <Button
            size="small"
            onClick={() => void translateForForm()}
            loading={translating}
            data-testid="merchant-translate"
            style={{ marginBottom: 12 }}
          >
            🌐 一键翻译（生成俄语 / 哈语）
          </Button>
          <Form.Item label="俄语展示名称" name="displayName_ru-RU">
            <Input />
          </Form.Item>
          <Form.Item label="哈语展示名称" name="displayName_kk-KZ">
            <Input />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={isRestoring ? '恢复商家' : '编辑商家'}
        open={editing !== null}
        onOk={() => void submitEdit()}
        onCancel={() => setEditing(null)}
        okText={isRestoring ? '恢复为启用' : '保存'}
        destroyOnClose
      >
        {isRestoring ? (
          <Typography.Paragraph type="secondary">
            该商家已归档。恢复后前台立即可见；如需修改名称或地址，请先恢复再编辑。
          </Typography.Paragraph>
        ) : null}
        <Form form={form} layout="vertical">
          <Form.Item label="展示名称" name="displayName" rules={[{ required: true }]}>
            <Input data-testid="merchant-edit-name" disabled={isRestoring} />
          </Form.Item>
          <Form.Item label="地址" name="addressText" rules={[{ required: true }]}>
            <Input disabled={isRestoring} />
          </Form.Item>
          <Form.Item
            label="状态"
            name="status"
            extra={isRestoring ? '保存后恢复为启用' : '归档请用表格里的「归档」按钮，需要填写原因'}
          >
            <Select options={editStatusOptions} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="归档商家"
        open={archiveTarget !== null}
        onOk={() => void archive()}
        onCancel={() => {
          setArchiveTarget(null);
          setArchiveReason('');
        }}
        okText="确认归档"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: archiving }}
        destroyOnClose
      >
        <Typography.Paragraph type="secondary">
          将把「{archiveTarget?.displayName ?? ''}」归档：前台立即不可见，数据保留；需要恢复时在「编辑」里把状态改回 active。
        </Typography.Paragraph>
        <Typography.Text strong>归档原因（必填）</Typography.Text>
        <Input.TextArea
          data-testid="merchant-archive-reason"
          rows={3}
          maxLength={500}
          showCount
          placeholder="例如：重复录入 / 商家已停业 / 信息不实"
          value={archiveReason}
          onChange={(event) => setArchiveReason(event.target.value)}
          style={{ marginTop: 8 }}
        />
      </Modal>
    </div>
  );
}
