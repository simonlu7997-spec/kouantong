/**
 * @ktt/api / routes/hotel-orders —— C 端住宿订单与支付意图（ARCH_SPEC §7.3）
 * POST /hotel-orders 占用库存 15 分钟；payment-intents 创建/复用支付宝支付单；GET 仅本人可见。
 */
import { z } from 'zod';
import { publicApi, KttError } from '@ktt/contracts';
import type { KyselyIdempotencyRepository } from '@ktt/db';
import type { StayUseCases } from '../bootstrap/stay.ts';
import type { PaymentUseCases } from '../bootstrap/payment.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { requireVisitor } from '../plugins/auth.ts';
import { envelope } from '../plugins/errors.ts';
import { idempotencyKeyOf } from '../plugins/guards.ts';
import {
  IDEMPOTENCY_WAIT_SLOW_MS,
  runIdempotent,
  sendIdempotentOutcome,
} from '../plugins/idempotency.ts';
import { hotelOrderViewFrom } from './projection.ts';

export interface HotelOrderRouteDeps {
  stay: StayUseCases;
  idempotency: KyselyIdempotencyRepository;
  payment?: PaymentUseCases;
  /** 分账红线校验需要读商家的收款账户（ARCH_SPEC §1644）。 */
  merchants?: {
    findById(id: string): Promise<{ id: string; category: string; alipayAccountRef: string | null } | null>;
  };
}

const orderPathParams = z.object({ id: z.string().uuid() });

const PREVIEW_TTL_MS = 5 * 60 * 1000;

export async function registerHotelOrderRoutes(app: AppFastify, deps: HotelOrderRouteDeps): Promise<void> {
  /**
   * 下单前二次验价（V2 §2.2 步骤 3）。
   * 只读不占库存；价变以 200 + changed 返回，让用户确认新价，不复用 KTT_2003 的状态语义。
   * 报价超过 5 分钟返回 KTT_2101（报价已过期），维持冻结错误码表不变。
   */
  app.post(
    '/hotel-orders/preview',
    { schema: { body: publicApi.hotelOrderPreviewInputSchema } },
    async (request, reply) => {
      const body = request.body as z.infer<typeof publicApi.hotelOrderPreviewInputSchema>;
      const now = new Date();
      if (body.pricedAt) {
        const pricedAt = new Date(body.pricedAt);
        if (!Number.isFinite(pricedAt.getTime()) || now.getTime() - pricedAt.getTime() > PREVIEW_TTL_MS) {
          throw new KttError('KTT_2101', '报价已过期，请重新查询房态');
        }
      }
      const offers = await deps.stay.offers.listOffers({
        merchantId: body.merchantId,
        checkIn: body.checkIn,
        checkOut: body.checkOut,
        roomCount: body.roomCount,
        guestCount: body.guestCount,
        locale: body.locale,
        roomTypeId: body.roomTypeId,
      });
      const offer = offers.find((item) => item.ratePlanId === body.ratePlanId);
      if (!offer) throw new KttError('KTT_2001', '房态不足');

      const changed = body.expectedTotalFen !== undefined && body.expectedTotalFen !== offer.totalFen;
      return reply.send(
        envelope(request, {
          merchantId: offer.merchantId,
          roomTypeId: offer.roomTypeId,
          ratePlanId: offer.ratePlanId,
          changed,
          previousTotalFen: body.expectedTotalFen ?? null,
          currentTotalFen: offer.totalFen,
          roomAmountFen: offer.roomAmountFen,
          nightly: offer.nightly,
          availableRooms: offer.availableRooms,
          paymentMode: offer.paymentMode,
          cancellationPolicyCode: offer.cancellationPolicyCode,
          pricedAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + PREVIEW_TTL_MS).toISOString(),
        }),
      );
    },
  );

  app.post('/hotel-orders', { schema: { body: publicApi.hotelOrderCreateInputSchema } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const body = request.body as z.infer<typeof publicApi.hotelOrderCreateInputSchema>;
    const outcome = await runIdempotent(
      { repository: deps.idempotency, scope: 'createHotelOrder:' + visitorId, key: idempotencyKeyOf(request), request, body },
      async () => {
        const order = await deps.stay.orders.createOrder({
          visitorId,
          roomTypeId: body.roomTypeId,
          checkIn: body.checkIn,
          checkOut: body.checkOut,
          guestCount: body.guestCount,
          roomCount: body.roomCount,
          contactName: body.contactName ?? null,
          contactPhone: body.contactPhone ?? null,
          specialRequests: body.specialRequests ?? null,
          ratePlanId: body.ratePlanId ?? null,
          arrivalTime: body.arrivalTime ?? null,
        });
        return {
          status: 200,
          body: envelope(request, {
            order: hotelOrderViewFrom(order),
            holdExpiresAt: (order.holdExpiresAt ?? new Date()).toISOString(),
            paymentRequired: true,
          }),
          resourceId: order.id,
        };
      },
    );
    return sendIdempotentOutcome(reply, outcome);
  });

  app.post(
    '/hotel-orders/:id/payment-intents',
    { schema: { params: orderPathParams, body: publicApi.paymentIntentInputSchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as z.infer<typeof orderPathParams>;
      const body = request.body as z.infer<typeof publicApi.paymentIntentInputSchema>;
      if (!deps.payment) throw new KttError('KTT_9000', '支付用例未装配');
      const order = await deps.stay.orders.getOrderForVisitor({ visitorId, orderId: params.id });
      if (order.status !== 'pending_payment') {
        throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'pending_payment' });
      }
      if (order.holdExpiresAt && order.holdExpiresAt.getTime() <= Date.now()) {
        throw new KttError('KTT_2002', '房态占用已过期');
      }

      // §1644 分账红线：收款方必须是履约酒店，平台只做分账接收方；
      // 酒店未配置支付宝二级商户号时不得伪造收款账户（旧实现用 merchantId 顶替）。
      const merchant = deps.merchants ? await deps.merchants.findById(order.merchantId) : null;
      if (deps.merchants && !merchant) throw new KttError('KTT_1003', '履约酒店不存在');
      if (merchant && merchant.category !== 'hotel') {
        throw new KttError('KTT_1002', '履约方不是住宿商家', { merchantId: merchant.id, category: merchant.category });
      }
      if (merchant && !merchant.alipayAccountRef) {
        throw new KttError('KTT_1000', '该酒店暂未开通在线支付，请选择到店现付', { merchantId: merchant.id });
      }
      // 金额必须与下单快照一致：防止调用方传入与订单不符的应付额。
      if (order.totalPayableFen !== order.roomAmountFen + order.depositFen) {
        throw new KttError('KTT_9000', '订单金额快照不一致', {
          totalPayableFen: order.totalPayableFen,
          roomAmountFen: order.roomAmountFen,
          depositFen: order.depositFen,
        });
      }
      const outcome = await runIdempotent(
        {
          repository: deps.idempotency,
          scope: 'hotelPaymentIntent:' + visitorId,
          key: idempotencyKeyOf(request),
          request,
          body,
          waitMs: IDEMPOTENCY_WAIT_SLOW_MS,
        },
        async () => {
          const intent = await deps.payment!.payments.createPaymentIntent({
            purpose: 'hotel_room',
            businessOrderId: order.id,
            payerVisitorId: visitorId,
            payeeMerchantId: order.merchantId,
            payeeAccountRef: merchant?.alipayAccountRef ?? order.merchantId,
            amountFen: order.totalPayableFen,
            subject: '住宿订单 ' + order.orderNo,
            returnPath: body.returnPath,
            ...(body.tradeType ? { tradeType: body.tradeType } : {}),
            idempotencyKey: idempotencyKeyOf(request) ?? order.id,
            commissionFen: order.commissionFen,
          });
          return {
            status: 200,
            body: envelope(request, {
              paymentNo: intent.paymentNo,
              alipayTradeParams: intent.alipayTradeParams,
              expiresAt: intent.expiresAt,
            }),
            resourceId: intent.paymentId,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  /** 提交住宿评价（P1-08）：仅已完成订单、一张订单一次；重复提交返回原评价。 */
  app.post(
    '/hotel-orders/:id/reviews',
    { schema: { params: orderPathParams, body: publicApi.hotelOrderReviewInputSchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as z.infer<typeof orderPathParams>;
      const body = request.body as z.infer<typeof publicApi.hotelOrderReviewInputSchema>;
      const outcome = await runIdempotent(
        {
          repository: deps.idempotency,
          scope: 'reviewHotelOrder:' + visitorId,
          key: idempotencyKeyOf(request),
          request,
          body,
        },
        async () => {
          const review = await deps.stay.reviews.submit({
            visitorId,
            orderId: params.id,
            ratings: body.ratings,
            tags: body.tags,
          });
          const summary = await deps.stay.reviews.summary(review.merchantId);
          return {
            status: 200,
            body: envelope(request, {
              review: {
                reviewId: review.id,
                orderId: review.orderId,
                ratings: review.ratings,
                tags: review.tags,
                status: review.status,
                createdAt: review.createdAt ? review.createdAt.toISOString() : null,
              },
              summary,
            }),
            resourceId: review.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  /** 用户取消（P0-15）：未支付释放库存，已支付转退款中并触发退款作业。 */
  app.post(
    '/hotel-orders/:id/cancel',
    { schema: { params: orderPathParams, body: publicApi.hotelOrderCancelInputSchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as z.infer<typeof orderPathParams>;
      const body = request.body as z.infer<typeof publicApi.hotelOrderCancelInputSchema>;
      const outcome = await runIdempotent(
        {
          repository: deps.idempotency,
          scope: 'cancelHotelOrder:' + visitorId,
          key: idempotencyKeyOf(request),
          request,
          body,
        },
        async () => {
          const order = await deps.stay.orders.cancelByVisitor({
            visitorId,
            orderId: params.id,
            reasonCode: body.reasonCode,
          });
          const refundStatus =
            order.status === 'refund_pending' ? 'pending' : order.status === 'refunded' ? 'refunded' : 'none';
          return {
            status: 200,
            body: envelope(request, { order: hotelOrderViewFrom(order), refundStatus }),
            resourceId: order.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.get('/hotel-orders/:id', { schema: { params: orderPathParams } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const params = request.params as z.infer<typeof orderPathParams>;
    const order = await deps.stay.orders.getOrderForVisitor({ visitorId, orderId: params.id });
    const snapshot = deps.payment
      ? await deps.payment.payments.getPaymentForBusinessOrder({ purpose: 'hotel_room', businessOrderId: order.id })
      : { payment: null, splits: [] };
    const payment = snapshot.payment
      ? {
          paymentNo: snapshot.payment.paymentNo,
          status: snapshot.payment.status,
          amountFen: snapshot.payment.amountFen,
          paidAt: snapshot.payment.paidAt ? snapshot.payment.paidAt.toISOString() : null,
        }
      : null;
    const splits = snapshot.splits.map((row) => ({
      recipientType: row.recipientType,
      amountFen: row.amountFen,
      status: row.status,
    }));
    const review = await deps.stay.reviews.findByOrder(order.id);
    return reply.send(
      envelope(request, {
        order: hotelOrderViewFrom(order),
        payment,
        splits,
        review: review
          ? {
              reviewId: review.id,
              orderId: review.orderId,
              ratings: review.ratings,
              tags: review.tags,
              status: review.status,
              createdAt: review.createdAt ? review.createdAt.toISOString() : null,
            }
          : null,
      }),
    );
  });
}
