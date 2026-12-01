/**
 * @ktt/api / routes/orders —— 我的订单统一事项源（ARCH_SPEC_redesign_v2 §5.2）
 * 聚合住宿 / 代搜 / 出行，返回首页事项卡所需的 title/subtitle/target。
 */
import { z } from 'zod';
import { publicApi } from '@ktt/contracts';
import type { Repositories } from '@ktt/db';
import type { AppFastify } from '../bootstrap/types.ts';
import { requireVisitor } from '../plugins/auth.ts';
import { envelope } from '../plugins/errors.ts';

export interface OrdersRouteDeps {
  repositories: Repositories;
}

export async function registerOrdersRoutes(app: AppFastify, deps: OrdersRouteDeps): Promise<void> {
  app.get('/me/orders', { schema: { querystring: publicApi.myOrdersQuerySchema } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const query = request.query as z.infer<typeof publicApi.myOrdersQuerySchema>;
    const repos = deps.repositories;

    if (query.type === 'hotel') {
      const page = await repos.hotelOrders.list({ visitorId, pageSize: 20 });
      const items = page.items.map((o) => ({
        orderId: o.id,
        orderNo: o.orderNo,
        type: 'hotel' as const,
        status: o.status,
        totalPayableFen: o.totalPayableFen,
        createdAt: o.createdAt.toISOString(),
        title: o.orderNo,
        subtitle: o.checkInDate + ' ~ ' + o.checkOutDate,
        imageUrl: null,
        target: { screen: 'stay' as const, query: { orderId: o.id } },
      }));
      return reply.send(envelope(request, { items, nextCursor: page.nextCursor }));
    }

    if (query.type === 'shopping') {
      const page = await repos.shoppingOrders.listByVisitor({ visitorId, pageSize: 20 });
      const items = page.items.map((o) => ({
        orderId: o.id,
        orderNo: o.orderNo,
        type: 'shopping' as const,
        status: o.status,
        totalPayableFen: o.totalPayableFen,
        createdAt: o.createdAt.toISOString(),
        title: o.orderNo,
        subtitle: o.status,
        imageUrl: null,
        target: { screen: 'shop' as const, query: { orderId: o.id } },
      }));
      return reply.send(envelope(request, { items, nextCursor: page.nextCursor }));
    }

    // ride：当前只有一个活动叫车单
    const active = await repos.rideRequests.findActiveByVisitor(visitorId);
    const items = active
      ? [{
          orderId: active.id,
          orderNo: active.id,
          type: 'ride' as const,
          status: active.status,
          totalPayableFen: 0,
          createdAt: active.createdAt.toISOString(),
          title: active.originText + ' → ' + active.destinationText,
          subtitle: active.status,
          imageUrl: null,
          target: { screen: 'ride' as const, query: { rideId: active.id } },
        }]
      : [];
    return reply.send(envelope(request, { items, nextCursor: null }));
  });
}
