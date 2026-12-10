/**
 * @ktt/api / routes/home —— 首页聚合（ARCH_SPEC_redesign_v2 §5.1.1）
 *
 * 聚合进行中事项（住宿/代搜/出行）、附近精选、通知计数，15 秒进程缓存。
 * 不返回手机号、取货码、备注、投诉详情或精确坐标。
 */
import { z } from 'zod';
import { publicApi } from '@ktt/contracts';
import type { Repositories } from '@ktt/db';
import type { AppFastify } from '../bootstrap/types.ts';
import { requireVisitor } from '../plugins/auth.ts';
import { envelope } from '../plugins/errors.ts';

export interface HomeRouteDeps {
  repositories: Repositories;
}

const HOME_CACHE_TTL_MS = 15 * 1000;
const cache = new Map<string, { at: number; value: unknown }>();

const ACTIVE_HOTEL_STATUSES = ['pending_inventory', 'pending_payment', 'paid', 'merchant_confirmed', 'checked_in'];
const ACTIVE_SHOPPING_REQUEST_STATUSES = ['clarifying', 'searching'];
/** 通知：由业务状态派生（最小实现），不新增表；已读水位线用 visitors.last_seen_at。 */
const NOTIFY_HOTEL_STATUSES = ['merchant_confirmed', 'checked_in', 'completed', 'refunded'] as const;
const NOTIFY_SHOPPING_STATUSES = ['ready_for_pickup', 'delivered'] as const;
const NOTIFY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const NOTIFY_LIMIT = 10;
const HOTEL_NOTICE_TITLE: Record<string, string> = {
  merchant_confirmed: '住宿订单已确认',
  checked_in: '已办理入住',
  completed: '住宿订单已完成',
  refunded: '住宿订单已退款',
};
const SHOPPING_NOTICE_TITLE: Record<string, string> = {
  ready_for_pickup: '代搜订单已到口岸自提点',
  delivered: '代搜订单已送达',
};
const RIDE_NOTICE_TITLE: Record<string, string> = {
  contacted: '司机已联系您',
  accepted: '司机已接单',
  completed: '行程已完成',
  cancelled: '行程已取消',
  expired: '叫车单已过期',
};

const ACTIVE_SHOPPING_ORDER_STATUSES = [
  'pending_quote',
  'pending_payment',
  'paid',
  'merchant_ordering',
  'shipped_to_merchant',
  'received_by_merchant',
  'ready_for_pickup',
];

function gridOf(lat: number, lng: number): string {
  return Math.round(lat * 100) + ',' + Math.round(lng * 100);
}

/** 口岸中心点（霍尔果斯口岸 · 中哈合作中心）：未授权定位时作为距离基准，语义为「距口岸」。 */
const PORT_CENTER = { longitude: 80.414614, latitude: 44.218381 } as const;

/** 首页「附近精选」只取吃住类目；services/transport/retail 不属于该区块，且不参与距离排序。 */
const HOME_NEARBY_PREFIXES = ['food', 'lodging', 'leisure'] as const;

/** 两点球面距离（米）。仅用于展示，不参与计费或派单。 */
function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number): number => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function isHomeNearby(code: string): boolean {
  return HOME_NEARBY_PREFIXES.some((prefix) => code === prefix || code.startsWith(prefix + '.'));
}

export async function registerHomeRoutes(app: AppFastify, deps: HomeRouteDeps): Promise<void> {
  app.get('/home', { schema: { querystring: publicApi.homeQuerySchema } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const query = request.query as z.infer<typeof publicApi.homeQuerySchema>;
    const grid = query.longitude !== undefined && query.latitude !== undefined
      ? gridOf(query.latitude, query.longitude)
      : 'port';
    const key = [visitorId, query.locale, grid].join('|');
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < HOME_CACHE_TTL_MS) {
      return reply.send(cached.value);
    }

    const repos = deps.repositories;
    // 「附近精选」只取吃住类目。按类目分别查询再合并，避免按创建时间截断导致整屏都是
    // 停车场/零售等非吃住商家（实测最新 60 条活跃商家全是 transport/services）。
    const [hotelOrders, shoppingRequests, shoppingOrders, rideRequest, notifyHotel, notifyShopping, visitor, ...nearbyGroups] = await Promise.all([
      repos.hotelOrders.list({ visitorId, statuses: ACTIVE_HOTEL_STATUSES as never[], pageSize: 6 }),
      repos.shoppingRequests.listByVisitor({ visitorId, pageSize: 6 }),
      repos.shoppingOrders.listByVisitor({ visitorId, pageSize: 6 }),
      repos.rideRequests.findActiveByVisitor(visitorId),
      repos.hotelOrders.list({ visitorId, statuses: [...NOTIFY_HOTEL_STATUSES] as never[], pageSize: NOTIFY_LIMIT }),
      repos.shoppingOrders.listByVisitor({ visitorId, pageSize: NOTIFY_LIMIT }),
      repos.visitors.findById(visitorId),
      ...HOME_NEARBY_PREFIXES.map((categoryCode) =>
        repos.merchants.list({ status: 'active', categoryCode, pageSize: 12 }),
      ),
    ]);
    const nearby = { items: nearbyGroups.flatMap((page) => page.items) };

    const activeItems: Array<Record<string, unknown>> = [];
    for (const order of hotelOrders.items) {
      activeItems.push({
        id: order.id,
        type: 'hotel_order',
        status: order.status,
        title: order.orderNo,
        subtitle: order.checkInDate + ' ~ ' + order.checkOutDate,
        target: { screen: 'order', query: { orderId: order.id, type: 'hotel' } },
      });
    }
    for (const req of shoppingRequests.items) {
      if (!ACTIVE_SHOPPING_REQUEST_STATUSES.includes(req.status)) continue;
      activeItems.push({
        id: req.id,
        type: 'shopping_request',
        status: req.status,
        title: req.originalText,
        subtitle: req.requestNo,
        target: { screen: 'shop', query: { requestId: req.id } },
      });
    }
    for (const order of shoppingOrders.items) {
      if (!ACTIVE_SHOPPING_ORDER_STATUSES.includes(order.status)) continue;
      activeItems.push({
        id: order.id,
        type: 'shopping_order',
        status: order.status,
        title: order.orderNo,
        subtitle: order.status,
        target: { screen: 'order', query: { orderId: order.id, type: 'shopping' } },
      });
    }
    if (rideRequest) {
      activeItems.push({
        id: rideRequest.id,
        type: 'ride_request',
        status: rideRequest.status,
        title: rideRequest.originText + ' → ' + rideRequest.destinationText,
        subtitle: rideRequest.status,
        target: { screen: 'ride', query: { rideId: rideRequest.id } },
      });
    }
    // 最多 6 条，按追加顺序即「最近更新优先」。
    activeItems.length = Math.min(activeItems.length, 6);

    const codes = await repos.merchants.categoryCodesFor(nearby.items.map((m) => m.id));

    // §7.17 距离语义：授权定位显示「距你」(basis=user)，未授权以口岸中心点为基准 (basis=port)。
    const userLng = query.longitude;
    const userLat = query.latitude;
    const hasUserLocation = userLng !== undefined && userLat !== undefined;
    const originLng = hasUserLocation ? userLng : PORT_CENTER.longitude;
    const originLat = hasUserLocation ? userLat : PORT_CENTER.latitude;

    const candidates = nearby.items
      .map((m) => {
        const categoryCode = codes.get(m.id) ?? m.category;
        const distanceMeters =
          m.longitude === null || m.latitude === null
            ? null
            : Math.round(haversineMeters(originLat, originLng, m.latitude, m.longitude));
        return { merchant: m, categoryCode, distanceMeters };
      })
      .filter((item) => isHomeNearby(item.categoryCode))
      .sort((a, b) => (a.distanceMeters ?? Number.MAX_SAFE_INTEGER) - (b.distanceMeters ?? Number.MAX_SAFE_INTEGER))
      // 首页「附近精选」改为 2×4 轮播（每屏 2 家、共 4 屏），因此取 8 条。
      .slice(0, 8);

    const cards = await repos.merchants.homeCardsFor(candidates.map((item) => item.merchant.id));
    // 商家名称按请求语言取译文，避免俄语/哈语首页显示中文店名。
    const nearbyTranslations = await repos.merchants.listTranslationsFor(
      candidates.map((item) => item.merchant.id),
    );
    const priceSummaryLabel = (fen: number): string => {
      const yuanText = String(Math.round(fen / 100));
      if (query.locale === 'ru-RU') return 'В среднем ¥' + yuanText;
      if (query.locale === 'kk-KZ') return 'Орташа ¥' + yuanText;
      return '人均 ¥' + yuanText;
    };
    const nearbyItems = candidates.map(({ merchant: m, categoryCode, distanceMeters }) => {
      const card = cards.get(m.id);
      const translations = nearbyTranslations.get(m.id) ?? [];
      const localized =
        translations.find((item) => item.locale === query.locale) ??
        translations.find((item) => item.locale === 'zh-CN') ??
        null;
      return {
        merchantId: m.id,
        categoryCode,
        displayName: localized?.displayName ?? m.displayName,
        ...(card?.coverImageUrl ? { imageUrl: card.coverImageUrl } : {}),
        ...(distanceMeters === null ? {} : { distanceMeters }),
        distanceBasis: (distanceMeters === null ? 'unknown' : hasUserLocation ? 'user' : 'port') as
          | 'unknown'
          | 'user'
          | 'port',
        // avgPriceFen 在领域类型里是可选的；null 与 undefined 都要跳过，不能直接参与运算。
        ...(m.avgPriceFen === null || m.avgPriceFen === undefined
          ? {}
          : { priceSummary: priceSummaryLabel(m.avgPriceFen) }),
        ...(card && card.ratingAvg !== null ? { rating: Number(card.ratingAvg.toFixed(1)) } : {}),
        target: { screen: 'stay' as const, query: { merchantId: m.id } },
      };
    });

    // ── 通知（派生式最小实现）：只读业务状态 + 已读水位线，不写新表 ──
    type Notice = {
      id: string;
      type: 'hotel' | 'shopping' | 'ride';
      status: string;
      title: string;
      occurredAt: string;
      read: boolean;
      target: { screen: 'stay' | 'shop' | 'ride' | 'order'; query: Record<string, string> };
    };
    const lastSeenAt = visitor?.lastSeenAt ?? null;
    const cutoff = Date.now() - NOTIFY_WINDOW_MS;
    const notices: Notice[] = [];

    for (const order of notifyHotel.items) {
      if (!(NOTIFY_HOTEL_STATUSES as readonly string[]).includes(order.status)) continue;
      notices.push({
        id: 'hotel:' + order.id + ':' + order.status,
        type: 'hotel',
        status: order.status,
        title: '住宿 · ' + order.orderNo + ' ' + (HOTEL_NOTICE_TITLE[order.status] ?? '状态更新'),
        occurredAt: order.updatedAt.toISOString(),
        read: false,
        target: { screen: 'order', query: { orderId: order.id, type: 'hotel' } },
      });
    }

    for (const order of notifyShopping.items) {
      if (!(NOTIFY_SHOPPING_STATUSES as readonly string[]).includes(order.status)) continue;
      notices.push({
        id: 'shop:' + order.id + ':' + order.status,
        type: 'shopping',
        status: order.status,
        title: '代搜 · ' + order.orderNo + ' ' + (SHOPPING_NOTICE_TITLE[order.status] ?? '状态更新'),
        occurredAt: order.updatedAt.toISOString(),
        read: false,
        target: { screen: 'shop', query: { orderId: order.id } },
      });
    }

    if (rideRequest) {
      const rideAt = rideRequest.closedAt ?? rideRequest.createdAt;
      if (rideRequest.contactedByVehicleId !== null || rideRequest.closedAt !== null) {
        notices.push({
          id: 'ride:' + rideRequest.id + ':' + rideRequest.status,
          type: 'ride',
          status: rideRequest.status,
          title:
            '叫车 · ' +
            rideRequest.originText +
            ' → ' +
            rideRequest.destinationText +
            ' ' +
            (RIDE_NOTICE_TITLE[rideRequest.status] ?? '状态更新'),
          occurredAt: rideAt.toISOString(),
          read: false,
          target: { screen: 'ride', query: { rideId: rideRequest.id } },
        });
      }
    }

    const notifications = notices
      .filter((item) => Date.parse(item.occurredAt) >= cutoff)
      .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
      .slice(0, NOTIFY_LIMIT)
      .map((item) => ({
        ...item,
        read: lastSeenAt !== null && Date.parse(item.occurredAt) <= lastSeenAt.getTime(),
      }));
    const unreadCount = notifications.filter((item) => !item.read).length;

    const payload = envelope(request, {
      location: {
        label: '霍尔果斯口岸 · 中哈合作中心',
        source: query.longitude !== undefined && query.latitude !== undefined ? 'authorized_location' : 'default',
      },
      notifications: { unreadCount, items: notifications },
      activeItems,
      nearby: nearbyItems,
      generatedAt: new Date().toISOString(),
    });
    cache.set(key, { at: Date.now(), value: payload });
    if (cache.size > 2000) {
      const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) cache.delete(oldest[0]);
    }
    return reply.send(payload);
  });

  /**
   * 通知已读：把 visitors.last_seen_at 推到当前时刻。
   * 通知本身是业务状态派生的，不存已读表；水位线之后产生的都算未读。
   */
  app.post('/home/notifications/seen', async (request, reply) => {
    const visitorId = requireVisitor(request);
    const now = new Date();
    await deps.repositories.visitors.touch(visitorId, now);
    // 清掉该访客的 /home 缓存，否则接下来 15 秒还可能返回旧的未读数。
    for (const key of cache.keys()) {
      if (key.startsWith(visitorId + '|')) cache.delete(key);
    }
    return reply.send(envelope(request, { seenAt: now.toISOString() }));
  });
}
