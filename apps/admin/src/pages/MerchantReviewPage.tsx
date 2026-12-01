/**
 * apps/admin/src/pages/MerchantReviewPage.tsx —— 商家批量复核入口。
 *
 * 干什么：
 *  - 列出 status=draft 的商家（当前主要是高德 POI 导入行）；
 *  - 勾选后批量「通过 → active」或「驳回 → archived」；
 *  - 走 POST /admin/merchants/batch-review，逐条复用 patchMerchant，
 *    保留乐观锁与审计日志（失败条目单独返回，不阻断其余）。
 *
 * 边界：只做状态流转，不改商家资料；类目/地址核对请到「商家库」页编辑。
 */
import { useCallback, useEffect, useState } from 'react';
import { App, Button, Input, Space, Table, Tag, TreeSelect, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { buildCategoryPath, buildCategoryTree } from '../lib/category-path.ts';
import { useAsync } from '../lib/use-async.ts';

interface ReviewRow {
  merchantId: string;
  category: string;
  categoryCode?: string | null;
  displayName: string;
  addressText: string;
  longitude: number | null;
  latitude: number | null;
  summary?: string;
}

interface ListData {
  items: ReviewRow[];
  nextCursor: string | null;
}

interface BatchResult {
  approved: number;
  rejected: number;
  failed: Array<{ merchantId: string; code: string }>;
}

export function MerchantReviewPage() {
  const { message, modal } = App.useApp();
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [categoryCode, setCategoryCode] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState('');
  const categories = useAsync(() => apiFetch<{ items: Array<{ code: string; parentCode: string | null; nameZh: string }> }>('/admin/merchant-categories'), []);
  const categoryPath = buildCategoryPath(categories.data?.items ?? []);
  const categoryTree = buildCategoryTree(categories.data?.items ?? []);

  const fetchPage = useCallback(
    async (cursor: string | null): Promise<ListData> => {
      const params = new URLSearchParams({ status: 'draft' });
      if (categoryCode) params.set('categoryCode', categoryCode);
      if (query.trim()) params.set('query', query.trim());
      if (cursor) params.set('cursor', cursor);
      return await apiFetch<ListData>('/admin/merchants?' + params.toString());
    },
    [categoryCode, query],
  );

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const page = await fetchPage(null);
      setRows(page.items);
      setNextCursor(page.nextCursor);
      setSelectedIds([]);
    } catch {
      message.error('加载待复核商家失败');
    } finally {
      setLoading(false);
    }
  }, [fetchPage, message]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async (): Promise<void> => {
    if (!nextCursor) return;
    setLoading(true);
    try {
      const page = await fetchPage(nextCursor);
      setRows((previous) => [...previous, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch {
      message.error('加载更多失败');
    } finally {
      setLoading(false);
    }
  };

  const review = async (action: 'approve' | 'reject'): Promise<void> => {
    if (selectedIds.length === 0) {
      message.warning('请先勾选商家');
      return;
    }
    const label = action === 'approve' ? '通过' : '驳回归档';
    const confirmed = await modal.confirm({
      title: '批量' + label,
      content:
        '将把选中的 ' +
        selectedIds.length +
        ' 家商家' +
        (action === 'approve' ? '转为「启用」，前台立即可见。' : '归档，前台不可见（可人工恢复）。'),
      okText: '确认' + label,
      cancelText: '取消',
    });
    if (!confirmed) return;

    setBusy(true);
    try {
      const result = await apiFetch<BatchResult>('/admin/merchants/batch-review', {
        method: 'POST',
        headers: withIdempotency(),
        body: { merchantIds: selectedIds, action },
      });
      const done = action === 'approve' ? result.approved : result.rejected;
      if (result.failed.length > 0) {
        message.warning('成功 ' + done + ' 条，失败 ' + result.failed.length + ' 条（见控制台）');
        console.warn('[merchant-review] failed', result.failed);
      } else {
        message.success('已' + label + ' ' + done + ' 条');
      }
      await load();
    } catch {
      message.error('批量操作失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const columns: TableColumnsType<ReviewRow> = [
    {
      title: '商家名称',
      dataIndex: 'displayName',
      render: (value: string) => <Typography.Text strong>{value}</Typography.Text>,
    },
    {
      title: '类目',
      dataIndex: 'categoryCode',
      width: 220,
      render: (value: string | null) => <Tag color="blue">{value ? categoryPath(value) : '未归类'}</Tag>,
    },
    { title: '地址', dataIndex: 'addressText', ellipsis: true },
    {
      title: '坐标',
      width: 150,
      render: (_value, row) =>
        row.longitude !== null && row.latitude !== null ? (
          <Typography.Text type="secondary">
            {row.longitude.toFixed(4)}, {row.latitude.toFixed(4)}
          </Typography.Text>
        ) : (
          <Tag color="orange">缺坐标</Tag>
        ),
    },
  ];

  return (
    <div className="ktt-admin-page" data-testid="merchant-review-page">
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        <Space wrap>
          <Typography.Title level={4} style={{ margin: 0 }}>
            商家复核
          </Typography.Title>
          <Typography.Text type="secondary">待复核 {rows.length} 家（高德导入为 draft，通过后才对外可见）</Typography.Text>
        </Space>

        <Space wrap>
          <Input.Search
            data-testid="review-query"
            allowClear
            placeholder="按名称 / 地址搜索"
            style={{ width: 260 }}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onSearch={() => void load()}
          />
          <TreeSelect
            data-testid="review-category"
            allowClear
            treeDefaultExpandAll
            placeholder="全部类目"
            style={{ width: 220 }}
            treeData={categoryTree}
            value={categoryCode}
            onChange={(value: string | undefined) => setCategoryCode(value)}
          />
          <Button onClick={() => void load()} loading={loading} data-testid="review-refresh">
            刷新
          </Button>
          <Button
            type="primary"
            disabled={selectedIds.length === 0 || busy}
            loading={busy}
            onClick={() => void review('approve')}
            data-testid="review-approve"
          >
            批量通过{selectedIds.length > 0 ? '（' + selectedIds.length + '）' : ''}
          </Button>
          <Button
            danger
            disabled={selectedIds.length === 0 || busy}
            loading={busy}
            onClick={() => void review('reject')}
            data-testid="review-reject"
          >
            批量驳回
          </Button>
        </Space>

        <Table<ReviewRow>
          rowKey="merchantId"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={rows}
          rowSelection={{
            selectedRowKeys: selectedIds,
            onChange: (keys) => setSelectedIds(keys.map(String)),
          }}
          pagination={false}
          data-testid="review-table"
        />

        <Space>
          {nextCursor ? (
            <Button onClick={() => void loadMore()} loading={loading} data-testid="review-more">
              加载更多
            </Button>
          ) : (
            <Typography.Text type="secondary">已到末页</Typography.Text>
          )}
        </Space>
      </Space>
    </div>
  );
}
