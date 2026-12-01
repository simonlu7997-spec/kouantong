/**
 * @ktt/api / routes/merchant-hotel-orders —— 商家住宿订单（ARCH_SPEC §7.4）
 * 列表、确认/拒绝、登记入住；写接口要求 Idempotency-Key，重复同决定成功。
 */
import { z } from 'zod';
import { merchantApi, KttError } from '@ktt/contracts';
import type { KyselyIdempotencyRepository } from '@ktt/db';
import type { HotelOrderStatus } from '@ktt/domain-stay';
import type { StayUseCases } from '../bootstrap/stay.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { envelope } from '../plugins/errors.ts';
import { idempotencyKeyOf, requireMerchantScope } from '../plugins/guards.ts';
import { runIdempotent, sendIdempotentOutcome } from '../plugins/idempotency.ts';
import { hotelOrderViewFrom } from './projection.ts';

export interface MerchantHotelOrderRouteDeps {
  stay: StayUseCases;
  idempotency: KyselyIdempotencyRepository;
}

const orderPathParams = z.object({ id: z.string().uuid() });
const HOTEL_ORDER_STATUSES: readonly HotelOrderStatus[] = [
  'pending_inventory',
  'pending_payment',
  'pending_merchant_confirmation',
  'paid',
  'merchant_confirmed',
  'checked_in',
  'completed',
  'cancelled',
  'refund_pending',
  'refunded',
  'expired',
];

export async function registerMerchantHotelOrderRoutes(app: AppFastify, deps: MerchantHotelOrderRouteDeps): Promise<void> {
  app.get('/merchant/hotel/orders', { schema: { querystring: merchantApi.merchantHotelOrdersQuerySchema } }, async (request, reply) => {
    const { merchantId } = requireMerchantScope(request, 'merchant.order.read');
    const query = request.query as z.infer<typeof merchantApi.merchantHotelOrdersQuerySchema>;
    let statuses: HotelOrderStatus[] | undefined;
    if (query.status !== undefined) {
      const status = HOTEL_ORDER_STATUSES.find((candidate) => candidate === query.status);
      if (!status) throw new KttError('KTT_1000', '未知订单状态', { status: query.status });
      statuses = [status];
    }
    const page = await deps.stay.orders.listMerchantOrders({
      merchantId,
      statuses,
      from: query.from,
      to: query.to,
      cursor: query.cursor ?? null,
    });
    return reply.send(envelope(request, { items: page.items.map(hotelOrderViewFrom), nextCursor: page.nextCursor }));
  });

  app.post(
    '/merchant/hotel/orders/:id/confirm',
    { schema: { params: orderPathParams, body: merchantApi.merchantOrderDecisionInputSchema } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.order.respond');
      const params = request.params as z.infer<typeof orderPathParams>;
      const body = request.body as z.infer<typeof merchantApi.merchantOrderDecisionInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'confirmMerchantHotelOrder:' + actor.staffUserId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const order = await deps.stay.orders.merchantConfirm({
            merchantId,
            orderId: params.id,
            accepted: body.accepted,
            reason: body.reason,
            actorId: actor.staffUserId,
            requestId: request.requestId,
            ipHash: null,
          });
          return { status: 200, body: envelope(request, { order: hotelOrderViewFrom(order) }), resourceId: order.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.post(
    '/merchant/hotel/orders/:id/check-in',
    { schema: { params: orderPathParams, body: merchantApi.merchantCheckInInputSchema } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.order.respond');
      const params = request.params as z.infer<typeof orderPathParams>;
      const body = request.body as z.infer<typeof merchantApi.merchantCheckInInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'checkInMerchantHotelOrder:' + actor.staffUserId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const order = await deps.stay.orders.merchantCheckIn({
            merchantId,
            orderId: params.id,
            checkedInAt: body.checkedInAt,
            actorId: actor.staffUserId,
            requestId: request.requestId,
            ipHash: null,
          });
          return { status: 200, body: envelope(request, { order: hotelOrderViewFrom(order) }), resourceId: order.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.post(
    '/merchant/hotel/orders/:id/check-out',
    { schema: { params: orderPathParams, body: merchantApi.merchantCheckOutInputSchema } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.order.respond');
      const params = request.params as z.infer<typeof orderPathParams>;
      const body = request.body as z.infer<typeof merchantApi.merchantCheckOutInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'checkOutMerchantHotelOrder:' + actor.staffUserId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const order = await deps.stay.orders.merchantCheckOut({
            merchantId,
            orderId: params.id,
            checkedOutAt: body.checkedOutAt ?? null,
            depositDisposition: body.depositDisposition,
            note: body.note ?? null,
            actorId: actor.staffUserId,
            requestId: request.requestId,
            ipHash: null,
          });
          return { status: 200, body: envelope(request, { order: hotelOrderViewFrom(order) }), resourceId: order.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );
}
