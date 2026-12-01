/**
 * @ktt/api / routes/me —— 我的页聚合（WorkBuddy 2026-10-20 设计稿「我的」）
 *
 * 返回账号卡、订单四筛选取数与列表、常用服务计数。
 * 不返回手机号明文、取货码、备注、精确坐标。
 */
import { z } from 'zod';
import type { Repositories } from '@ktt/db';
import type { AppFastify } from '../bootstrap/types.ts';
import { requireVisitor } from '../plugins/auth.ts';
import { envelope } from '../plugins/errors.ts';

export interface MeRouteDeps {
  repositories: Repositories;
  /** 仅用于把访客本人的联系方式回填到自己的下单表单；不写日志、不进响应缓存。 */
  contacts?: { reveal(ciphertext: Buffer): string };
}

const PENDING_PAYMENT = new Set(['pending_payment']);
const PENDING_CHECKIN = new Set(['paid', 'merchant_confirmed']);
const PENDING_REVIEW = new Set(['completed', 'delivered']);
const HOTEL_STATUS_LABEL: Record<string, string> = {
  pending_inventory: '占用房态中',
  pending_payment: '待支付',
  paid: '已支付',
  merchant_confirmed: '商家已确认',
  checked_in: '已入住',
  completed: '已完成',
  cancelled: '已取消',
  refund_pending: '退款处理中',
  refunded: '已退款',
  expired: '已过期',
};
const SHOPPING_STATUS_LABEL: Record<string, string> = {
  pending_quote: '待报价',
  pending_payment: '待支付',
  paid: '已支付',
  merchant_ordering: '采购中',
  shipped_to_merchant: '运往商家',
  received_by_merchant: '商家已收货',
  ready_for_pickup: '待取货',
  delivered: '已送达',
  cancelled: '已取消',
  refund_pending: '退款处理中',
  refunded: '已退款',
};
const RIDE_STATUS_LABEL: Record<string, string> = {
  searching: '广播中',
  contacted: '司机已联系',
  accepted: '已接单',
  boarding: '上车中',
  completed: '已完成',
  cancelled: '已取消',
  expired: '已过期',
};

const meQuerySchema = z.object({ locale: z.string().optional() });

type MeOrder = {
  orderId: string;
  type: 'hotel' | 'shopping' | 'ride';
  title: string;
  subtitle: string;
  status: string;
  statusLabel: string;
  amountFen: number;
  createdAt: string;
  target: { screen: string; query?: Record<string, string> };
};

function bucketOf(status: string): 'pending_payment' | 'pending_checkin' | 'pending_review' | 'other' {
  if (PENDING_PAYMENT.has(status)) return 'pending_payment';
  if (PENDING_CHECKIN.has(status)) return 'pending_checkin';
  if (PENDING_REVIEW.has(status)) return 'pending_review';
  return 'other';
}

export async function registerMeRoutes(app: AppFastify, deps: MeRouteDeps): Promise<void> {
  /**
   * 本人最近一次住宿订单的联系人（P0 填单预填）。
   * 只返回当前访客自己的数据；解密失败按“未保存”处理，不抛出、不记录明文。
   */
  app.get('/me/contact', async (request, reply) => {
    const visitorId = requireVisitor(request);
    const page = await deps.repositories.hotelOrders.list({ visitorId, pageSize: 20 });
    const order = page.items.find((item) => item.contactName || item.contactPhoneCiphertext);
    if (!order) return reply.send(envelope(request, { contact: null }));
    let phone: string | null = null;
    if (order.contactPhoneCiphertext && deps.contacts) {
      try {
        phone = deps.contacts.reveal(order.contactPhoneCiphertext);
      } catch {
        phone = null;
      }
    }
    return reply.send(
      envelope(request, {
        contact: { name: order.contactName ?? null, phone },
      }),
    );
  });

  app.get('/me/profile', { schema: { querystring: meQuerySchema } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const repos = deps.repositories;

    const [hotelPage, shoppingPage, activeRide] = await Promise.all([
      repos.hotelOrders.list({ visitorId, pageSize: 20 }),
      repos.shoppingOrders.listByVisitor({ visitorId, pageSize: 20 }),
      repos.rideRequests.findActiveByVisitor(visitorId),
    ]);

    const items: MeOrder[] = [];

    for (const order of hotelPage.items) {
      items.push({
        orderId: order.id,
        type: 'hotel',
        title: order.orderNo,
        subtitle: order.checkInDate + ' ~ ' + order.checkOutDate,
        status: order.status,
        statusLabel: HOTEL_STATUS_LABEL[order.status] ?? order.status,
        amountFen: Number(order.totalPayableFen ?? 0),
        createdAt: order.createdAt.toISOString(),
        target: { screen: 'stay', query: { orderId: order.id } },
      });
    }

    for (const order of shoppingPage.items) {
      items.push({
        orderId: order.id,
        type: 'shopping',
        title: order.orderNo,
        subtitle: '代搜订单',
        status: order.status,
        statusLabel: SHOPPING_STATUS_LABEL[order.status] ?? order.status,
        amountFen: Number(order.totalPayableFen ?? 0),
        createdAt: order.createdAt.toISOString(),
        target: { screen: 'shop', query: { orderId: order.id } },
      });
    }

    if (activeRide) {
      items.push({
        orderId: activeRide.id,
        type: 'ride',
        title: activeRide.originText + ' → ' + activeRide.destinationText,
        subtitle: '叫车',
        status: activeRide.status,
        statusLabel: RIDE_STATUS_LABEL[activeRide.status] ?? activeRide.status,
        amountFen: 0,
        createdAt: activeRide.createdAt.toISOString(),
        target: { screen: 'ride', query: { rideId: activeRide.id } },
      });
    }

    items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));

    const counts = { all: items.length, pending_payment: 0, pending_checkin: 0, pending_review: 0 };
    for (const item of items) {
      const bucket = bucketOf(item.status);
      if (bucket !== 'other') counts[bucket] += 1;
    }

    return reply.send(
      envelope(request, {
        profile: {
          displayName: null,
          memberTier: items.length >= 3 ? 'vip' : 'visitor',
          phoneMasked: null,
          locales: '中文 / Русский / Қазақша',
        },
        orders: { counts, items: items.slice(0, 20) },
        services: { coupons: 0, favorites: 0, addresses: 0 },
        version: 'v2.0',
      }),
    );
  });
}
