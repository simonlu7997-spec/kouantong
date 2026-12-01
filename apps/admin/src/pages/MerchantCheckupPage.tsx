/**
 * @ktt/admin / pages / MerchantCheckupPage —— 商户资料自检。
 *
 * 目标：商户登录后一眼看到「资料完成度 + 还缺什么」，缺项直接给跳转入口。
 * 只读：全部基于商户自己已有权限的接口，不写库、不新增后端。
 * 判断原则：只用接口能确证的事实；拿不到的字段（如营业时间明细）不臆造。
 */
import { Card, List, Progress, Space, Tag, Typography } from 'antd';
import { Link } from 'react-router-dom';
import { apiFetch } from '../lib/api.ts';
import { useAsync } from '../lib/use-async.ts';

interface ProfileData {
  merchant: {
    merchantId: string;
    category: string;
    displayName: string;
    addressText: string;
    longitude: number | null;
    latitude: number | null;
    featureTags?: string[];
    parkingTags?: string[];
    status: string;
    version: number;
  };
  translations: Array<{ locale: string; displayName: string; summary: string; addressText: string; notices: string | null }>;
}

interface RoomTypeRow {
  roomTypeId: string;
  nameZh: string;
  status: string;
}

interface OfferingRow {
  offeringId: string;
  name: string;
  status: string;
}

interface InventoryRow {
  date: string;
  availableRooms: number;
}

interface CheckItem {
  key: string;
  title: string;
  hint: string;
  ok: boolean;
  link?: string;
  linkLabel?: string;
}

function isoDateOffset(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function MerchantCheckupPage() {
  const profile = useAsync(() => apiFetch<ProfileData>('/merchant/profile'), []);
  const category = profile.data?.merchant.category ?? '';
  const isHotel = category === 'hotel';
  const isMenu = category === 'restaurant' || category === 'leisure';

  const roomTypes = useAsync(
    () => (isHotel ? apiFetch<{ items: RoomTypeRow[] }>('/merchant/hotel/room-types') : Promise.resolve({ items: [] })),
    [isHotel],
  );
  const ratePlans = useAsync(
    () => (isHotel ? apiFetch<{ items: unknown[] }>('/merchant/hotel/rate-plans') : Promise.resolve({ items: [] })),
    [isHotel],
  );
  // 库存接口强制要求 roomTypeId：按房型逐个查未来 7 天，再合并统计。
  const roomTypeIds = (roomTypes.data?.items ?? []).map((item) => item.roomTypeId).slice(0, 10);
  const inventory = useAsync(
    () => {
      if (!isHotel || roomTypeIds.length === 0) return Promise.resolve({ items: [] });
      const from = isoDateOffset(0);
      const to = isoDateOffset(6);
      return Promise.all(
        roomTypeIds.map((id) =>
          apiFetch<{ items: InventoryRow[] }>(
            '/merchant/hotel/inventory?roomTypeId=' + id + '&from=' + from + '&to=' + to,
          ),
        ),
      ).then((lists) => ({ items: lists.flatMap((list) => list.items) }));
    },
    [isHotel, roomTypeIds.join(',')],
  );
  const offerings = useAsync(
    () => (isMenu ? apiFetch<{ items: OfferingRow[] }>('/merchant/offerings') : Promise.resolve({ items: [] })),
    [isMenu],
  );

  const merchant = profile.data?.merchant;
  const translations = profile.data?.translations ?? [];
  const translationOf = (locale: string) => translations.find((item) => item.locale === locale);
  const zh = translationOf('zh-CN');

  const checks: CheckItem[] = [
    {
      key: 'status',
      title: '商户状态为「营业中」',
      hint: '状态不是 active 时，详情页与搜索结果不会对外展示。',
      ok: merchant?.status === 'active',
      link: '/merchant/profile',
      linkLabel: '查看资料',
    },
    {
      key: 'basic',
      title: '展示名与地址已填写',
      hint: '展示名、地址是详情页与列表的必填项。',
      ok: Boolean(merchant?.displayName && merchant?.addressText),
      link: '/merchant/profile',
      linkLabel: '去补充',
    },
    {
      key: 'geo',
      title: '经纬度已填写',
      hint: '没有坐标时地图无标记、导航只能退化按名称搜索、无法算距离。',
      ok: merchant?.longitude != null && merchant?.latitude != null,
      link: '/merchant/profile',
      linkLabel: '去补充',
    },
    {
      key: 'ru',
      title: '俄语资料已填写',
      hint: '俄语用户会优先看到俄语展示名与简介；缺省时回落中文。',
      ok: Boolean(translationOf('ru-RU')?.displayName),
      link: '/merchant/profile',
      linkLabel: '去补充',
    },
    {
      key: 'kk',
      title: '哈萨克语资料已填写',
      hint: '哈萨克语用户会优先看到哈语展示名与简介；缺省时回落中文。',
      ok: Boolean(translationOf('kk-KZ')?.displayName),
      link: '/merchant/profile',
      linkLabel: '去补充',
    },
    {
      key: 'summary',
      title: '简介已填写',
      hint: '简介会展示在详情页首屏；空简介会让用户失去判断依据。',
      ok: Boolean((zh?.summary ?? '').trim()),
      link: '/merchant/profile',
      linkLabel: '去补充',
    },
    {
      key: 'tags',
      title: '标签/设施已填写',
      hint: '如清真、停车、会俄语等，用于筛选与小二哥推荐。',
      ok: (merchant?.featureTags?.length ?? 0) + (merchant?.parkingTags?.length ?? 0) > 0,
      link: '/merchant/profile',
      linkLabel: '去补充',
    },
  ];

  if (isHotel) {
    checks.push(
      {
        key: 'rooms',
        title: '至少 1 个房型',
        hint: '没有房型时详情页「房型与预订」为空，无法下单。',
        ok: (roomTypes.data?.items.length ?? 0) > 0,
        link: '/merchant/inventory',
        linkLabel: '去维护',
      },
      {
        key: 'plans',
        title: '至少 1 个价格方案',
        hint: '房型有了但没有价格方案，用户仍然订不了。',
        ok: (ratePlans.data?.items.length ?? 0) > 0,
        link: '/merchant/rate-plans',
        linkLabel: '去维护',
      },
      {
        key: 'inventory',
        title: '未来 7 天有房态',
        hint: '没有库存行的日期不可售；建议至少覆盖未来 7 天。',
        ok: (inventory.data?.items.length ?? 0) > 0,
        link: '/merchant/inventory',
        linkLabel: '去维护',
      },
    );
  }

  if (isMenu) {
    const active = (offerings.data?.items ?? []).filter((item) => item.status === 'active');
    checks.push({
      key: 'offerings',
      title: '至少 1 个在售菜品/服务',
      hint: '没有在售项时详情页「推荐菜品/服务」为空。',
      ok: active.length > 0,
      link: '/merchant/offerings',
      linkLabel: '去维护',
      });
  }

  const total = checks.length;
  const passed = checks.filter((item) => item.ok).length;
  const percent = total === 0 ? 0 : Math.round((passed / total) * 100);
  const loading = profile.loading || roomTypes.loading || ratePlans.loading || inventory.loading || offerings.loading;

  return (
    <div className="ktt-admin-page" data-testid="merchant-checkup-page">
      <Typography.Title level={4}>资料自检</Typography.Title>
      <Typography.Paragraph type="secondary">
        按检查项补齐资料后，商户详情页、搜索结果与预订链路才会完整展示。
      </Typography.Paragraph>
      {profile.error ? (
        <Typography.Paragraph type="danger" data-testid="page-error">
          {profile.error}
        </Typography.Paragraph>
      ) : null}
      <Card loading={loading} style={{ marginBottom: 16 }}>
        <Space direction="vertical" size={4} style={{ width: '100%' }}>
          <Typography.Text strong>
            完成度 {passed}/{total} 项（{percent}%）
          </Typography.Text>
          <Progress
            percent={percent}
            status={percent === 100 ? 'success' : 'active'}
            data-testid="checkup-progress"
          />
        </Space>
      </Card>
      <Card title="检查项">
        <List
          dataSource={checks}
          renderItem={(item) => (
            <List.Item
              data-testid={'checkup-item-' + item.key}
              actions={
                item.ok
                  ? [<Tag color="green" key="ok">已完成</Tag>]
                  : [
                      <Tag color="orange" key="todo">待补充</Tag>,
                      item.link ? (
                        <Link to={item.link} key="go">
                          {item.linkLabel ?? '去补充'}
                        </Link>
                      ) : null,
                    ]
              }
            >
              <List.Item.Meta
                title={item.title}
                description={item.hint}
              />
            </List.Item>
          )}
        />
      </Card>
    </div>
  );
}
