/**
 * @ktt/api / routes/merchant-shopping —— 商家派单、履约状态与看板（ARCH_SPEC §7.4 Task 16-17）。
 * 所有查询强制 merchant scope；派单接单用「首次决定生效」的原子状态迁移；看板数据延迟 ≤15 分钟。
 */
import { z } from 'zod';
import { merchantApi, KttError } from '@ktt/contracts';
import type { KyselyIdempotencyRepository, Repositories } from '@ktt/db';
import type { DispatchStatus, ShoppingOrderStatus } from '@ktt/domain-shopping';
import type { ShoppingUseCases } from '../bootstrap/shopping.ts';
import type { LeadUseCases } from '../bootstrap/lead.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { envelope } from '../plugins/errors.ts';
import { idempotencyKeyOf, requireMerchantScope } from '../plugins/guards.ts';
import { runIdempotent, sendIdempotentOutcome } from '../plugins/idempotency.ts';
import { dispatchTaskViewFrom, shoppingOrderViewFrom } from './projection.ts';

export interface MerchantShoppingRouteDeps {
  shopping: ShoppingUseCases;
  lead: LeadUseCases;
  idempotency: KyselyIdempotencyRepository;
  repositories: Repositories;
}

const dispatchPathParams = z.object({ id: z.string().uuid() });
const orderPathParams = z.object({ id: z.string().uuid() });

const DISPATCH_STATUSES: readonly DispatchStatus[] = [
  'pending',
  'assigned',
  'accepted',
  'rejected',
  'in_progress',
  'completed',
  'cancelled',
];

export async function registerMerchantShoppingRoutes(app: AppFastify, deps: MerchantShoppingRouteDeps): Promise<void> {
  app.get('/merchant/dispatch-tasks', { schema: { querystring: merchantApi.merchantDispatchQuerySchema } }, async (request, reply) => {
    const { merchantId } = requireMerchantScope(request, 'merchant.order.read');
    const query = request.query as z.infer<typeof merchantApi.merchantDispatchQuerySchema>;
    let status: DispatchStatus | undefined;
    if (query.status !== undefined) {
      status = DISPATCH_STATUSES.find((candidate) => candidate === query.status);
      if (!status) throw new KttError('KTT_1000', '未知派单状态', { status: query.status });
    }
    const page = await deps.shopping.dispatch.listForMerchant({
      merchantId,
      ...(status ? { status } : {}),
      cursor: query.cursor ?? null,
    });
    // 派单列表带上代购链接与「是否已按链接下单」，供服务商直接复制并标记。
    const orders = await Promise.all(
      page.items.map((task) => deps.repositories.shoppingOrders.findById(task.shoppingOrderId)),
    );
    const orderById = new Map(orders.filter((order) => order !== null).map((order) => [order.id, order]));
    return reply.send(
      envelope(request, {
        items: page.items.map((task) => {
          const order = orderById.get(task.shoppingOrderId) ?? null;
          return {
            ...dispatchTaskViewFrom(task),
            sourceUrl: order?.sourceUrl ?? null,
            sourceLinkUsed: order?.sourceLinkUsed ?? false,
            pickupCode: order?.pickupCode ?? null,
            pickupRedeemedAt: order?.pickupRedeemedAt ? order.pickupRedeemedAt.toISOString() : null,
          };
        }),
        nextCursor: page.nextCursor,
      }),
    );
  });

  app.post(
    '/merchant/dispatch-tasks/:id/accept',
    { schema: { params: dispatchPathParams, body: merchantApi.dispatchDecisionInputSchema } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.dispatch.accept');
      const params = request.params as z.infer<typeof dispatchPathParams>;
      const body = request.body as z.infer<typeof merchantApi.dispatchDecisionInputSchema>;
      const result = await deps.shopping.dispatch.decide({
        merchantId,
        dispatchTaskId: params.id,
        accepted: body.accepted,
        reason: body.reason ?? null,
        actorId: actor.staffUserId,
        requestId: request.requestId,
      });
      return reply.send(
        envelope(request, {
          task: dispatchTaskViewFrom(result.task),
          shoppingOrder: shoppingOrderViewFrom(result.shoppingOrder),
        }),
      );
    },
  );

  app.patch(
    '/merchant/shopping-orders/:id/status',
    { schema: { params: orderPathParams, body: merchantApi.merchantShoppingOrderStatusInputSchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.order.respond');
      const params = request.params as z.infer<typeof orderPathParams>;
      const body = request.body as z.infer<typeof merchantApi.merchantShoppingOrderStatusInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'updateMerchantShoppingOrderStatus:' + merchantId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const order = await deps.shopping.orders.merchantUpdateStatus({
            merchantId,
            orderId: params.id,
            status: body.status as ShoppingOrderStatus,
            externalPurchaseNo: body.externalPurchaseNo ?? null,
            version: body.version,
          });
          return { status: 200, body: envelope(request, { order: shoppingOrderViewFrom(order) }), resourceId: order.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  // 提货码核销：仅订单归属商家、且只能核销一次。
  app.post(
    '/merchant/shopping-orders/:id/redeem-pickup',
    { schema: { params: orderPathParams } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.order.respond');
      const params = request.params as z.infer<typeof orderPathParams>;
      const order = await deps.shopping.orders.redeemPickupCode({
        merchantId,
        orderId: params.id,
        staffUserId: actor.staffUserId,
      });
      return reply.send(envelope(request, { order: shoppingOrderViewFrom(order) }));
    },
  );

  // 代购商确认「已按联盟链接下单」：人工标记，用于返点对账。
  app.patch(
    '/merchant/shopping-orders/:id/source-link-used',
    { schema: { params: orderPathParams, body: z.object({ used: z.boolean() }) } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.order.respond');
      const params = request.params as z.infer<typeof orderPathParams>;
      const body = request.body as { used: boolean };
      const order = await deps.shopping.orders.setSourceLinkUsed({
        merchantId,
        orderId: params.id,
        used: body.used,
      });
      return reply.send(envelope(request, { order: shoppingOrderViewFrom(order) }));
    },
  );

  app.get('/merchant/dashboard', { schema: { querystring: merchantApi.merchantDashboardQuerySchema } }, async (request, reply) => {
    const { merchantId } = requireMerchantScope(request, 'merchant.dashboard.read');
    const query = request.query as z.infer<typeof merchantApi.merchantDashboardQuerySchema>;
    const summary = await deps.lead.dashboard.summary({ merchantId, from: query.from, to: query.to });
    return reply.send(envelope(request, summary));
  });
}
