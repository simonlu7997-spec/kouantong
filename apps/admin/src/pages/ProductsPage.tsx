import { useCallback, useEffect, useState } from 'react';
import { App, Button, Input, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { PRODUCT_SOURCE_LABEL, RECORD_STATUS_LABEL, statusLabel } from '../lib/constants.ts';
import { formatDateTime, formatFen } from '../lib/format.ts';
import { ProductDetailProfileEditor } from './ProductDetailProfileEditor.tsx';

interface ProductRow {
  productId: string;
  sourcePlatform: string;
  sourceProductId: string;
  categoryId: string | null;
  titleZh: string;
  sourceUrl: string;
  minPriceFen: number | null;
  maxPriceFen: number | null;
  status: string;
  lastSyncedAt: string;
}

interface ProductListData {
  items: ProductRow[];
  nextCursor: string | null;
}

const STATUS_OPTIONS = Object.entries(RECORD_STATUS_LABEL).map(([value, label]) => ({ value, label }));

export function ProductsPage() {
  const { message } = App.useApp();
  const [source, setSource] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState('');
  const [uncategorizedOnly, setUncategorizedOnly] = useState(false);
  const [classifyFor, setClassifyFor] = useState<ProductRow | null>(null);
  const [detailFor, setDetailFor] = useState<ProductRow | null>(null);
  const [categoryId, setCategoryId] = useState('');
  const [status, setStatus] = useState<string | undefined>(undefined);

  const [items, setItems] = useState<ProductRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildQuery = useCallback(
    (cursor?: string | null): string => {
      const params = new URLSearchParams(
        Object.entries({ source, query: query || undefined }).filter(([, v]) => Boolean(v)) as [string, string][],
      );
      if (cursor) params.set('cursor', cursor);
      return '/admin/products?' + params.toString();
    },
    [source, query],
  );

  /** 回到第一页：筛选变化、归类后、档案保存后都走这里。 */
  const reload = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const page = await apiFetch<ProductListData>(buildQuery());
      setItems(page.items);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [buildQuery]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** 追加下一页；末页之后按钮消失。 */
  const loadMore = useCallback(async (): Promise<void> => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await apiFetch<ProductListData>(buildQuery(nextCursor));
      setItems((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载更多失败');
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, buildQuery, message]);

  const rows = uncategorizedOnly ? items.filter((row) => row.categoryId === null) : items;

  const submitClassify = async () => {
    if (!classifyFor) return;
    await apiFetch('/admin/products/' + classifyFor.productId, {
      method: 'PATCH',
      headers: withIdempotency(),
      body: { categoryId: categoryId || null, status },
    });
    message.success('商品已归类');
    setClassifyFor(null);
    setCategoryId('');
    reload();
  };

  const columns: TableColumnsType<ProductRow> = [
    { title: '标题', dataIndex: 'titleZh', ellipsis: true },
    { title: '来源', dataIndex: 'sourcePlatform', width: 100, render: (value: string) => statusLabel(PRODUCT_SOURCE_LABEL, value) },
    {
      title: '分类',
      dataIndex: 'categoryId',
      width: 160,
      render: (value: string | null) =>
        value === null ? <Tag color="orange" data-testid="product-uncategorized">未归类</Tag> : <Typography.Text code>{value.slice(0, 8)}</Typography.Text>,
    },
    { title: '价格区间', width: 160, render: (_value, row) => formatFen(row.minPriceFen) + ' ~ ' + formatFen(row.maxPriceFen) },
    { title: '状态', dataIndex: 'status', width: 110, render: (value: string) => <Tag>{statusLabel(RECORD_STATUS_LABEL, value)}</Tag> },
    { title: '同步时间', dataIndex: 'lastSyncedAt', width: 170, render: (value: string) => formatDateTime(value) },
    {
      title: '操作',
      width: 200,
      render: (_value, row) => (
        <Space size={8}>
          <Button size="small" data-testid="product-classify" onClick={() => setClassifyFor(row)}>
            人工归类
          </Button>
          <Button size="small" data-testid="product-detail-profile" onClick={() => setDetailFor(row)}>
            详情档案
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <div className="ktt-admin-page" data-testid="products-page">
      <Typography.Title level={4}>商品池管理</Typography.Title>
      <Typography.Paragraph type="secondary">
        官方兜底回填的商品可能存在空 <Typography.Text code>category_id</Typography.Text>，需人工归类。
      </Typography.Paragraph>
      <div className="ktt-admin-toolbar">
        <Select
          data-testid="product-source"
          aria-label="来源"
          allowClear
          placeholder="来源"
          style={{ width: 140 }}
          options={[
            { value: '1688', label: '1688' },
            { value: 'taobao', label: '淘宝' },
            { value: 'pdd', label: '拼多多' },
            { value: 'jd', label: '京东' },
          ]}
          value={source}
          onChange={setSource}
        />
        <Input.Search data-testid="product-query" placeholder="标题关键字" style={{ width: 220 }} onSearch={setQuery} />
        <Button data-testid="product-uncategorized-only" type={uncategorizedOnly ? 'primary' : 'default'} onClick={() => setUncategorizedOnly((value) => !value)}>
          仅看未归类
        </Button>
      </div>
      {error ? <Typography.Paragraph type="danger" data-testid="page-error">{error}</Typography.Paragraph> : null}
      <Table<ProductRow>
        rowKey="productId"
        loading={loading}
        columns={columns}
        dataSource={rows}
        pagination={{
          pageSize: 20,
          showSizeChanger: false,
          showTotal: (total) => '共 ' + String(total) + ' 个商品（已加载）',
        }}
      />
      <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 12 }}>
        <Typography.Text type="secondary" data-testid="product-loaded-count">
          已加载 {items.length} 个{nextCursor ? '，还有更多' : '（已全部加载）'}
        </Typography.Text>
        {nextCursor ? (
          <Button loading={loadingMore} onClick={() => void loadMore()} data-testid="product-load-more">
            加载更多
          </Button>
        ) : null}
      </div>

      <Modal title="人工归类" open={classifyFor !== null} onOk={() => void submitClassify()} onCancel={() => setClassifyFor(null)} okText="保存" destroyOnClose>
        <Space direction="vertical" style={{ width: '100%' }}>
          <Input data-testid="classify-category-id" placeholder="分类 UUID（留空表示清除）" value={categoryId} onChange={(event) => setCategoryId(event.target.value)} />
          <Select
            data-testid="classify-status"
            aria-label="状态"
            allowClear
            placeholder="状态"
            style={{ width: '100%' }}
            options={STATUS_OPTIONS}
            value={status}
            onChange={setStatus}
          />
        </Space>
      </Modal>

      <Modal
        title={'详情档案 · ' + (detailFor?.titleZh ?? '')}
        open={detailFor !== null}
        onCancel={() => setDetailFor(null)}
        footer={null}
        width={980}
        destroyOnClose
      >
        {detailFor ? (
          <ProductDetailProfileEditor productId={detailFor.productId} onSaved={() => { setDetailFor(null); reload(); }} />
        ) : null}
      </Modal>
    </div>
  );
}
