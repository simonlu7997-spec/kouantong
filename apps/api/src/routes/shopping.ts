/**
 * @ktt/api / routes/shopping —— C 端购物代搜（ARCH_SPEC §7.3 Task 16）。
 * 需求 -> 报价检索 -> 选定（生成订单与派单）/ 订单读取 / 确认收货 / 支付意图。
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { paginationQuerySchema, publicApi, KttError } from '@ktt/contracts';
import { encryptField } from '@ktt/domain-identity';
import type { KyselyIdempotencyRepository, Repositories } from '@ktt/db';
import type { ShoppingUseCases } from '../bootstrap/shopping.ts';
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
import {
  dispatchTaskViewFrom,
  shoppingOrderViewFrom,
  shoppingQuoteViewFrom,
  shoppingRequestListViewFrom,
  shoppingRequestViewFrom,
} from './projection.ts';

export interface ShoppingRouteDeps {
  shopping: ShoppingUseCases;
  idempotency: KyselyIdempotencyRepository;
  payment?: PaymentUseCases;
  /** 商品详情读模型（ARCH_SPEC-detail-pages-v1 §3.2 GET /products/{id}）。 */
  repositories: Repositories;
  /** PII 加密密钥；联系方式只落密文。 */
  fieldEncryptionKey: string;
}

const requestPathParams = z.object({ id: z.string().uuid() });
const orderPathParams = z.object({ id: z.string().uuid() });

export async function registerShoppingRoutes(app: AppFastify, deps: ShoppingRouteDeps): Promise<void> {
  /**
   * GET /shopping/fulfillers —— 可接代搜派单的商家（宾馆或代搜履约商）。
   * 用户在选完报价后指定由谁来履约，通常就是自己入住的酒店。
   */
  app.get('/shopping/fulfillers', async (request, reply) => {
    requireVisitor(request);
    const items = await deps.shopping.fulfillers.listActiveFulfillers(50);
    return reply.send(
      envelope(request, {
        items: items.map((item) => ({
          merchantId: item.id,
          displayName: item.displayName,
          addressText: item.addressText,
        })),
      }),
    );
  });

  app.post('/shopping/requests', { schema: { body: publicApi.shoppingRequestInputSchema } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const body = request.body as z.infer<typeof publicApi.shoppingRequestInputSchema>;
    const outcome = await runIdempotent(
      { repository: deps.idempotency, scope: 'createShoppingRequest:' + visitorId, key: idempotencyKeyOf(request), request, body },
      async () => {
        const result = await deps.shopping.requests.createRequest({
          visitorId,
          locale: body.locale,
          originalText: body.originalText,
          ...(body.conversationId !== undefined ? { conversationId: body.conversationId } : {}),
          ...(body.specifications !== undefined ? { specifications: body.specifications } : {}),
          ...(body.budgetMinFen !== undefined ? { budgetMinFen: body.budgetMinFen } : {}),
          ...(body.budgetMaxFen !== undefined ? { budgetMaxFen: body.budgetMaxFen } : {}),
          ...(body.neededBy !== undefined ? { neededBy: body.neededBy } : {}),
        });
        return {
          status: 200,
          body: envelope(request, shoppingRequestViewFrom(result.request, result.missingSlots)),
          resourceId: result.request.id,
        };
      },
    );
    return sendIdempotentOutcome(reply, outcome);
  });

  app.get(
    '/shopping/requests',
    { schema: { querystring: paginationQuerySchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const query = request.query as z.infer<typeof paginationQuerySchema>;
      const page = await deps.shopping.requests.listRequestsForVisitor({
        visitorId,
        cursor: query.cursor ?? null,
        pageSize: query.pageSize,
      });
      return reply.send(
        envelope(request, {
          items: page.items.map(shoppingRequestListViewFrom),
          nextCursor: page.nextCursor,
          pageSize: query.pageSize,
        }),
      );
    },
  );

  app.post(
    '/shopping/requests/:id/search',
    { schema: { params: requestPathParams, body: publicApi.shoppingSearchInputSchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as z.infer<typeof requestPathParams>;
      const body = request.body as z.infer<typeof publicApi.shoppingSearchInputSchema>;
      const result = await deps.shopping.quotes.search({
        visitorId,
        requestId: params.id,
        refresh: body.refresh,
      });
      return reply.send(
        envelope(request, {
          request: shoppingRequestViewFrom(result.request),
          quotes: result.quotes.map(shoppingQuoteViewFrom),
          searchMode: result.searchMode,
        }),
      );
    },
  );

  app.post(
    '/shopping/requests/:id/select',
    { schema: { params: requestPathParams, body: publicApi.shoppingSelectInputSchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as z.infer<typeof requestPathParams>;
      const body = request.body as z.infer<typeof publicApi.shoppingSelectInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'selectShoppingQuote:' + visitorId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const result = await deps.shopping.orders.selectQuote({
            visitorId,
            requestId: params.id,
            quoteId: body.quoteId,
            ...(body.preferredFulfillerMerchantId !== undefined
              ? { preferredFulfillerMerchantId: body.preferredFulfillerMerchantId }
              : {}),
          });
          return {
            status: 200,
            body: envelope(request, {
              shoppingOrder: shoppingOrderViewFrom(result.order),
              dispatchTask: dispatchTaskViewFrom(result.dispatchTask),
            }),
            resourceId: result.order.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.get('/shopping-orders/:id', { schema: { params: orderPathParams } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const params = request.params as z.infer<typeof orderPathParams>;
    const detail = await deps.shopping.orders.getDetailForVisitor({ visitorId, orderId: params.id });
    return reply.send(
      envelope(request, {
        order: shoppingOrderViewFrom(detail.order),
        quote: detail.quote ? shoppingQuoteViewFrom(detail.quote) : null,
        dispatch: detail.dispatchTask ? dispatchTaskViewFrom(detail.dispatchTask) : null,
      }),
    );
  });

  app.post(
    '/shopping-orders/:id/confirm-delivery',
    { schema: { params: orderPathParams, body: publicApi.shoppingConfirmDeliveryInputSchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as z.infer<typeof orderPathParams>;
      const order = await deps.shopping.orders.confirmDelivery({ visitorId, orderId: params.id });
      return reply.send(envelope(request, { order: shoppingOrderViewFrom(order) }));
    },
  );

  app.post(
    '/shopping-orders/:id/payment-intents',
    { schema: { params: orderPathParams, body: publicApi.paymentIntentInputSchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as z.infer<typeof orderPathParams>;
      const body = request.body as z.infer<typeof publicApi.paymentIntentInputSchema>;
      if (!deps.payment) throw new KttError('KTT_9000', '支付用例未装配');
      const order = await deps.shopping.orders.getOrderForVisitor({ visitorId, orderId: params.id });
      // 建单不再自动绑定履约商：未派单的订单还没有收款方，支付会落到无主状态。
      // 两种「不能付」的原因必须让前端能区分，否则用户会被误导成「没派单」。
      if (order.fulfillerMerchantId === null) {
        throw new KttError('KTT_2003', '订单尚未派单，暂不可支付', {
          reason: 'not_dispatched',
          status: order.status,
        });
      }
      if (order.paymentMode !== 'alipay_split') {
        throw new KttError('KTT_2003', '该商家未开通在线收款，请联系商家线下支付', {
          reason: 'merchant_not_online',
          paymentMode: order.paymentMode,
        });
      }
      if (order.fulfillerMerchantId === null) throw new KttError('KTT_2003', '订单尚未指派履约商家');
      if (order.status !== 'pending_payment') {
        throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'pending_payment' });
      }
      const outcome = await runIdempotent(
        {
          repository: deps.idempotency,
          scope: 'shoppingPaymentIntent:' + visitorId,
          key: idempotencyKeyOf(request),
          request,
          body,
          waitMs: IDEMPOTENCY_WAIT_SLOW_MS,
        },
        async () => {
          const intent = await deps.payment!.payments.createPaymentIntent({
            purpose: 'shopping_goods_service',
            businessOrderId: order.id,
            payerVisitorId: visitorId,
            payeeMerchantId: order.fulfillerMerchantId as string,
            payeeAccountRef: order.fulfillerMerchantId as string,
            amountFen: order.totalPayableFen,
            subject: '代搜订单 ' + order.orderNo,
            returnPath: body.returnPath,
            ...(body.tradeType ? { tradeType: body.tradeType } : {}),
            idempotencyKey: idempotencyKeyOf(request) ?? order.id,
            commissionFen: order.platformFeeFen,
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

  /**
   * GET /products/:id —— 代搜商品详情（ARCH_SPEC-detail-pages-v1 §3.2）。
   * 只读；报价缺失或过期返回 KTT_2101，绝不用旧价糊弄。
   * 三语文案按请求 locale 投影，缺失回退中文并标 fallback_zh。
   */
  app.get(
    '/products/:id',
    {
      schema: {
        params: z.object({ id: z.string().uuid() }),
        querystring: z.object({ locale: publicApi.merchantListQuerySchema.shape.locale }),
      },
    },
    async (request, reply) => {
      const params = request.params as { id: string };
      const query = request.query as { locale: 'zh-CN' | 'ru-RU' | 'kk-KZ' };
      const detail = await deps.repositories.productDetails.getDetail(params.id);
      if (!detail) throw new KttError('KTT_1003', '商品不存在');
      const profile = detail.profile;
      // 目录商品（如京东精选池同步进来的商品）没有商家报价，走「外部购买」降级详情：
      // 展示官方标题/图/价并给出官方购买链接，而不是直接 409 让用户什么都看不到。
      if (!profile) {
        const pickFallback = <T extends { locale: string }>(items: T[]): T | undefined =>
          items.find((item) => item.locale === query.locale) ??
          items.find((item) => item.locale === 'zh-CN') ??
          items[0];
        const fallbackTranslation = pickFallback(detail.translations);
        const fallbackGallery = [detail.imageUrl, ...(detail.galleryUrls ?? [])].filter(
          (url): url is string => typeof url === 'string' && url.length > 0,
        );
        return reply.send(
          envelope(request, {
            productId: detail.productId,
            originalTitle: detail.titleZh,
            translatedTitle: fallbackTranslation?.translatedTitle ?? null,
            translationStatus: fallbackTranslation?.translationStatus ?? 'fallback_zh',
            media: fallbackGallery.slice(0, 3).map((url) => ({
              url,
              sceneType: 'gallery' as const,
              authorizationStatus: 'pending' as const,
              caption: null,
            })),
            quote: null,
            catalog: {
              mode: 'external' as const,
              platform: detail.sourcePlatform,
              priceFen: detail.minPriceFen ?? 0,
              purchaseUrl: detail.sourceUrl,
            },
            recommendation: {
              reasonText: fallbackTranslation?.recommendationReason ?? '',
              factTags: detail.sellerName ? [detail.sellerName] : [],
              degraded: true,
            },
            // 前端按非空对象渲染交付模块：给空结构而不是 null，避免 data.delivery.daysMin 抛错白屏。
            delivery: { daysMin: null, daysMax: null, pointType: 'unknown' as const, note: '' },
            skus: [],
            attributes: [],
            disclosures: [],
            reviewsSummary: { average: null, sampleCount: 0, sourceLabel: 'official_catalog' },
            actions: ['openExternal'],
          }),
        );
      }
      if (new Date(profile.quoteExpiresAt).getTime() < Date.now()) {
        throw new KttError('KTT_2101', '报价已过期，请刷新');
      }

      const pick = <T extends { locale: string }>(items: T[]): T | undefined =>
        items.find((item) => item.locale === query.locale) ??
        items.find((item) => item.locale === 'zh-CN') ??
        items[0];

      const translation = pick(detail.translations);
      const goodsFen = detail.minPriceFen ?? 0;

      const skus = detail.skus.map((sku) => {
        const label = pick(sku.labels);
        return {
          skuId: sku.skuId,
          label: label?.label ?? sku.sourceSkuRef,
          plainHint: label?.plainHint ?? null,
          priceFen: sku.priceFen,
          stockState: sku.stockState,
        };
      });

      const attributes = detail.attributes
        .map((attribute) => {
          const value = pick(attribute.values);
          return {
            code: attribute.attributeCode,
            name: value?.name ?? attribute.attributeCode,
            value: value?.value ?? '',
            unit: value?.unit ?? null,
          };
        })
        .filter((attribute) => attribute.value.length > 0)
        .slice(0, 20);

      const disclosures = detail.disclosures
        .map((disclosure) => {
          const text = pick(disclosure.texts);
          return {
            code: disclosure.disclosureCode,
            text: text?.text ?? '',
            requiredAck: disclosure.requiredAck,
          };
        })
        .filter((disclosure) => disclosure.text.length > 0)
        .slice(0, 10);

      const authorized =
        profile.sourceAuthorizationStatus === 'authorized' ? ('authorized' as const) : ('pending' as const);
      const galleryUrls = [detail.imageUrl, ...(detail.galleryUrls ?? [])].filter(
        (url): url is string => typeof url === 'string' && url.length > 0,
      );
      const media = galleryUrls.slice(0, 3).map((url) => ({
        url,
        sceneType: 'gallery' as const,
        authorizationStatus: authorized,
        caption: null,
      }));

      return reply.send(
        envelope(request, {
          productId: detail.productId,
          originalTitle: detail.titleZh,
          translatedTitle: translation?.translatedTitle ?? null,
          translationStatus: translation?.translationStatus ?? 'fallback_zh',
          media,
          quote: {
            goodsFen,
            freightFen: profile.freightFen,
            serviceFeeFen: profile.serviceFeeFen,
            totalFen: goodsFen + profile.freightFen + profile.serviceFeeFen,
            currency: 'CNY',
            generatedAt: (profile.quoteGeneratedAt ?? new Date()).toISOString(),
            expiresAt: new Date(profile.quoteExpiresAt).toISOString(),
          },
          recommendation: {
            // 只陈述可核验事实，不生成价格、库存或时效。
            reasonText: translation?.recommendationReason ?? '',
            factTags: [
              ...(detail.sellerName ? [detail.sellerName] : []),
              ...(profile.sales30d !== null ? ['30d:' + String(profile.sales30d)] : []),
            ].slice(0, 8),
            degraded: translation === undefined || translation.translationStatus !== 'human',
          },
          delivery: {
            daysMin: profile.deliveryDaysMin,
            daysMax: profile.deliveryDaysMax,
            pointType: profile.deliveryPointType,
            note: translation?.deliveryNote ?? '',
          },
          skus,
          attributes,
          disclosures,
          reviewsSummary: { average: null, sampleCount: 0, sourceLabel: 'driver_verified' },
          actions: ['call', 'navigate', 'submitLead'],
        }),
      );
    },
  );

  /** GET /products/:id/reviews —— 代搜履约评价分页（只读）。 */
  app.get(
    '/products/:id/reviews',
    {
      schema: {
        params: z.object({ id: z.string().uuid() }),
        querystring: publicApi.detailReviewQuerySchema,
      },
    },
    async (request, reply) => {
      const params = request.params as { id: string };
      const query = request.query as z.infer<typeof publicApi.detailReviewQuerySchema>;
      const page = await deps.repositories.detailExtras.listProductReviews({
        productId: params.id,
        cursor: query.cursor ?? null,
        limit: query.limit,
      });
      const items = page.items.map((item) => ({
        reviewId: item.reviewId,
        authorMasked: '司机',
        score: item.rating,
        tags: item.tags.slice(0, 12),
        originalText: item.content.slice(0, 2000),
        originalLocale: item.originalLocale as 'zh-CN' | 'ru-RU' | 'kk-KZ',
        displayText: item.content.slice(0, 2000),
        translationStatus: 'original' as const,
        // 仅履约完成后可评价，故恒为已验证。
        verified: true,
        createdAt: item.createdAt.toISOString(),
      }));
      return reply.send(envelope(request, { items, nextCursor: page.nextCursor }));
    },
  );

  /** GET /products/:id/alternatives —— 超预算或断货时的候选替代品。 */
  app.get(
    '/products/:id/alternatives',
    {
      schema: {
        params: z.object({ id: z.string().uuid() }),
        querystring: z.object({ locale: publicApi.merchantListQuerySchema.shape.locale }),
      },
    },
    async (request, reply) => {
      const params = request.params as { id: string };
      const alternatives = await deps.repositories.detailExtras.listAlternatives({
        productId: params.id,
        limit: 20,
      });
      return reply.send(
        envelope(request, {
          items: alternatives.map((item) => ({
            productId: item.productId,
            title: item.titleZh,
            totalFen: item.minPriceFen ?? 0,
            stockState: item.stockState,
          })),
        }),
      );
    },
  );

  /**
   * POST /products/:id/leads —— 代搜留资（ARCH_SPEC-detail-pages-v1 §3.2）。
   * 访客态 + 幂等键；联系方式 AES-256-GCM 加密；7 天失效。
   * 只建线索，不生成订单、不收款。
   */
  app.post(
    '/products/:id/leads',
    {
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: publicApi.productLeadInputSchema,
      },
    },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as { id: string };
      const body = request.body as z.infer<typeof publicApi.productLeadInputSchema>;
      if (body.skuUncertain && body.skuId) {
        throw new KttError('KTT_1000', 'skuId 与 skuUncertain 不能同时成立');
      }
      const key =
        idempotencyKeyOf(request) ??
        createHash('sha256')
          .update(visitorId + '\u0000productLead\u0000' + JSON.stringify(body))
          .digest('hex');

      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'createProductLead:' + visitorId, key, request, body },
        async () => {
          const result = await deps.repositories.productDetails.createSearchLead({
            productId: params.id,
            visitorId,
            selectedSkuId: body.skuId ?? null,
            skuUncertain: body.skuUncertain,
            budgetFen: body.budgetFen ?? null,
            // 只记录取货点类型，不落完整地址。
            deliveryPointType: body.hotelRef ? 'hotel_frontdesk' : 'unknown',
            hotelRef: body.hotelRef ?? null,
            contactPhoneCiphertext: body.contactPhone
              ? encryptField(body.contactPhone, deps.fieldEncryptionKey)
              : null,
            note: body.note ?? null,
            expiresAt: new Date(Date.now() + 7 * 86_400_000),
          });
          return {
            status: 200,
            body: envelope(request, {
              leadId: result.leadId,
              status: result.status,
              expiresAt: result.expiresAt.toISOString(),
            }),
            resourceId: result.leadId,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );
}
