/**
 * @ktt/api / routes/admin —— 运营后台商家 CRUD（ARCH_SPEC §7.5）
 * 仅运营/超管；写接口要求 Idempotency-Key，修改写审计前后值并做乐观锁。
 */
import { z } from 'zod';
import { KttError, adminApi, redactSensitiveText } from '@ktt/contracts';
import { CATALOG_REINDEX_JOB_TYPE, CATALOG_SYNC_JOB_TYPE, type TranslationPort } from '@ktt/domain-catalog';
import type { KyselyIdempotencyRepository, Repositories } from '@ktt/db';
import type { MerchantUseCases } from '../bootstrap/merchant.ts';
import type { PromotionUseCases } from '../bootstrap/promotion.ts';
import type { StayUseCases } from '../bootstrap/stay.ts';
import type { ShoppingUseCases } from '../bootstrap/shopping.ts';
import { envelope } from '../plugins/errors.ts';
import { idempotencyKeyOf, requirePermission } from '../plugins/guards.ts';
import { runIdempotent, sendIdempotentOutcome } from '../plugins/idempotency.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import type { CatalogUseCases } from '../bootstrap/catalog.ts';
import { RealJdUnionOrderProvider } from '@ktt/adapters';
import { dispatchTaskViewFrom, hotelOrderViewFrom, merchantCardFrom } from './projection.ts';

export interface AdminRouteDeps {
  /** 后台一键翻译（ARCH_SPEC v1.0.8 / 任务 27）：复用 DeepSeek 翻译适配器。 */
  translator: TranslationPort;
  merchant: MerchantUseCases;
  promotion: PromotionUseCases;
  idempotency: KyselyIdempotencyRepository;
  stay: StayUseCases;
  shopping: ShoppingUseCases;
  catalog: Pick<CatalogUseCases, 'assertSyncJobAllowed'>;
  repositories: Repositories;
  /**
   * 京东联盟订单行同步（返点对账）。
   * 未配置 App Key/Secret 时为 null：端点显式 400，绝不伪造「已接通」。
   */
  jdUnion: { gatewayUrl: string; appKey: string; appSecret: string } | null;
}

const merchantPathParams = z.object({ id: z.string().uuid() });
const orderPathParams = z.object({ id: z.string().uuid() });
const productPathParams = z.object({ id: z.string().uuid() });
const conversationPathParams = z.object({ id: z.string().uuid() });
const ANALYTICS_CACHE_TTL_MS = 5 * 60 * 1000;

interface PromotionCampaignLike {
  id: string;
  campaignCode: string;
  advertiserName: string;
  placement: string;
  status: string;
  targetType: string;
  targetValue: string;
  imageUrl: string | null;
  merchantId: string | null;
  sourcePlatformCode: string | null;
  priority: number;
  startsAt: Date;
  endsAt: Date;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}
function promotionViewFrom(c: PromotionCampaignLike) {
  return {
    id: c.id,
    campaignCode: c.campaignCode,
    advertiserName: c.advertiserName,
    placement: c.placement,
    status: c.status,
    targetType: c.targetType,
    targetValue: c.targetValue,
    imageUrl: c.imageUrl,
    merchantId: c.merchantId,
    sourcePlatformCode: c.sourcePlatformCode,
    priority: c.priority,
    startsAt: c.startsAt.toISOString(),
    endsAt: c.endsAt.toISOString(),
    version: c.version,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}
const analyticsCache = new Map<string, { at: number; value: Awaited<ReturnType<Repositories['adminRead']['analyticsOverview']>> }>();

export async function registerAdminRoutes(app: AppFastify, deps: AdminRouteDeps): Promise<void> {
  /**
   * 京东联盟订单行（返点对账）。
   * 官方单次查询窗口 ≤ 1 小时，同步时按 55 分钟切窗，避免边界溢出被拒（453）。
   */
  const jdUnionOrderProvider = deps.jdUnion
    ? new RealJdUnionOrderProvider({
        gatewayUrl: deps.jdUnion.gatewayUrl,
        appKey: deps.jdUnion.appKey,
        appSecret: deps.jdUnion.appSecret,
      })
    : null;

  app.post(
    '/admin/jd-union/orders/sync',
    {
      schema: {
        body: z.object({ minutes: z.number().int().min(1).max(60).optional() }).optional(),
      },
    },
    async (request, reply) => {
      requirePermission(request, 'admin.order.override');
      if (!jdUnionOrderProvider) {
        throw new KttError('KTT_1001', '京东联盟 App Key/Secret 未配置');
      }
      const body = (request.body ?? {}) as { minutes?: number };
      const minutes = body.minutes ?? 60;
      const end = new Date();
      const start = new Date(end.getTime() - minutes * 60 * 1000);

      const windows: Array<{ from: Date; to: Date }> = [];
      let cursor = start.getTime();
      const stepMs = 55 * 60 * 1000;
      while (cursor < end.getTime()) {
        const to = Math.min(cursor + stepMs, end.getTime());
        windows.push({ from: new Date(cursor), to: new Date(to) });
        cursor = to;
      }

      let fetched = 0;
      let upserted = 0;
      const pageSize = 20;
      for (const window of windows) {
        let pageIndex = 1;
        for (;;) {
          const result = await jdUnionOrderProvider.fetchRows({
            startTime: window.from,
            endTime: window.to,
            pageIndex,
            pageSize,
          });
          fetched += result.rows.length;
          if (result.rows.length > 0) {
            upserted += await deps.repositories.jdUnionOrders.upsertMany(result.rows);
          }
          if (result.rows.length < pageSize || pageIndex >= 50) break;
          pageIndex += 1;
        }
      }

      return reply.send(
        envelope(request, {
          minutes,
          windows: windows.length,
          fetched,
          upserted,
          from: start.toISOString(),
          to: end.toISOString(),
        }),
      );
    },
  );

  app.get(
    '/admin/jd-union/orders',
    {
      schema: {
        querystring: z.object({
          from: z.string().optional(),
          to: z.string().optional(),
          page: z.coerce.number().int().min(1).optional(),
          pageSize: z.coerce.number().int().min(1).max(100).optional(),
        }),
      },
    },
    async (request, reply) => {
      requirePermission(request, 'admin.order.read');
      const query = request.query as { from?: string; to?: string; page?: number; pageSize?: number };
      const page = query.page ?? 1;
      const pageSize = query.pageSize ?? 20;
      const from = query.from ? new Date(query.from) : undefined;
      const to = query.to ? new Date(query.to) : undefined;
      const [page1, summary] = await Promise.all([
        deps.repositories.jdUnionOrders.list({
          ...(from ? { from } : {}),
          ...(to ? { to } : {}),
          limit: pageSize,
          offset: (page - 1) * pageSize,
        }),
        deps.repositories.jdUnionOrders.summary({
          ...(from ? { from } : {}),
          ...(to ? { to } : {}),
        }),
      ]);
      return reply.send(
        envelope(request, {
          items: page1.items.map((item) => ({
            orderId: item.orderId,
            skuId: item.skuId,
            skuName: item.skuName,
            skuNum: item.skuNum,
            validCode: item.validCode,
            orderTime: item.orderTime ? item.orderTime.toISOString() : null,
            finishTime: item.finishTime ? item.finishTime.toISOString() : null,
            commissionRate: item.commissionRate,
            estimateFeeFen: item.estimateFeeFen,
            actualFeeFen: item.actualFeeFen,
            syncedAt: item.syncedAt.toISOString(),
          })),
          total: page1.total,
          page,
          pageSize,
          summary,
        }),
      );
    },
  );

  app.get('/admin/merchants', { schema: { querystring: adminApi.adminMerchantListQuerySchema } }, async (request, reply) => {
    requirePermission(request, 'admin.merchant.read');
    const query = request.query as z.infer<typeof adminApi.adminMerchantListQuerySchema>;
    const page = await deps.merchant.queryService.listForAdmin({
      category: query.category,
      ...(query.categoryCode !== undefined ? { categoryCode: query.categoryCode } : {}),
      status: query.status,
      query: query.query,
      ...(query.pageSize !== undefined ? { pageSize: query.pageSize } : {}),
      cursor: query.cursor ?? null,
    });
    // 后台列表同时返回三级类目编码：旧 category 枚举只有 4 个值，
    // transport/services 会被映射成 leisure，直接展示会误导（例如停车场显示成「休闲」）。
    const codes = await deps.repositories.merchants.categoryCodesFor(page.items.map((item) => item.merchantId));
    return reply.send(
      envelope(request, {
        items: page.items.map((item) => ({ ...item, categoryCode: codes.get(item.merchantId) ?? null })),
        nextCursor: page.nextCursor,
      }),
    );
  });

  // ── 商家子资源增删（媒体 / 证照 / 团购券 / 推荐项） ─────────────────────────

  app.post(
    '/admin/merchants/:id/media',
    { schema: { params: merchantPathParams, body: adminApi.adminMerchantMediaInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminMerchantMediaInputSchema>;
      const mediaId = await deps.repositories.merchants.createMedia(params.id, body);
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.media.create',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: null,
        afterData: { mediaId, ...body },
      });
      return reply.send(envelope(request, { mediaId }));
    },
  );
  // P1-01：特殊营业日（运营维护；商家侧另有一套 /merchant/special-hours）。
  const adminSpecialHourSchema = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    isClosed: z.boolean(),
    openTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/).nullable().optional(),
    closeTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/).nullable().optional(),
    note: z.string().max(200).nullable().optional(),
  });

  app.get('/admin/merchants/:id/special-hours', { schema: { params: merchantPathParams } }, async (request, reply) => {
    requirePermission(request, 'admin.merchant.read');
    const params = request.params as z.infer<typeof merchantPathParams>;
    const items = await deps.repositories.merchants.listSpecialHours(params.id);
    return reply.send(envelope(request, { items }));
  });

  app.post(
    '/admin/merchants/:id/special-hours',
    { schema: { params: merchantPathParams, body: adminSpecialHourSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof adminSpecialHourSchema>;
      if (!body.isClosed && (!body.openTime || !body.closeTime)) {
        throw new KttError('KTT_1000', '营业日必须填写开始与结束时间');
      }
      const id = await deps.repositories.merchants.upsertSpecialHour(params.id, body);
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.special_hour.upsert',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: null,
        afterData: { specialHourId: id, ...body },
      });
      return reply.send(envelope(request, { specialHourId: id }));
    },
  );

  app.delete(
    '/admin/merchants/:id/special-hours/:subId',
    { schema: { params: adminApi.adminMerchantSubPathParams } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof adminApi.adminMerchantSubPathParams>;
      const deleted = await deps.repositories.merchants.deleteSpecialHour(params.id, params.subId);
      if (!deleted) throw new KttError('KTT_1003', '特殊营业日不存在');
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.special_hour.delete',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: { specialHourId: params.subId },
        afterData: null,
      });
      return reply.send(envelope(request, { deleted: true }));
    },
  );

  // P1-02：媒体排序与封面选择（只改 kind/sortOrder/caption）。
  app.patch(
    '/admin/merchants/:id/media/:subId',
    {
      schema: {
        params: adminApi.adminMerchantSubPathParams,
        body: z.object({
          kind: z.enum(['cover', 'gallery', 'menu', 'certificate']).optional(),
          sortOrder: z.number().int().min(0).max(999).optional(),
          captionZh: z.string().max(200).nullable().optional(),
        }),
      },
    },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof adminApi.adminMerchantSubPathParams>;
      const body = request.body as { kind?: 'cover' | 'gallery' | 'menu' | 'certificate'; sortOrder?: number; captionZh?: string | null };
      const updated = await deps.repositories.merchants.updateMedia(params.id, params.subId, body);
      if (!updated) throw new KttError('KTT_1003', '媒体不存在');
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.media.update',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: null,
        afterData: { mediaId: params.subId, ...body },
      });
      return reply.send(envelope(request, { updated: true }));
    },
  );

  app.delete(
    '/admin/merchants/:id/media/:subId',
    { schema: { params: adminApi.adminMerchantSubPathParams } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof adminApi.adminMerchantSubPathParams>;
      if (!(await deps.repositories.merchants.deleteMedia(params.id, params.subId))) {
        throw new KttError('KTT_1003', '媒体不存在');
      }
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.media.delete',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: { mediaId: params.subId },
        afterData: null,
      });
      return reply.send(envelope(request, { deleted: true }));
    },
  );

  // ── 住宿政策档案（入住/退房、押金、宠物、儿童、加床）──────────────────
  const hotelProfileBodySchema = z.object({
    checkInTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/).optional(),
    checkOutTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/).optional(),
    depositPolicyCode: z.enum(['none', 'cash_at_hotel', 'card_preauth', 'unknown']).optional(),
    petsPolicyCode: z.enum(['not_allowed', 'allowed', 'on_request', 'unknown']).optional(),
    childrenPolicyCode: z.enum(['free_under_6', 'free_under_12', 'on_request', 'not_allowed', 'unknown']).optional(),
    extraBedAvailable: z.boolean().optional(),
    // ── 详情页字段（ARCH_SPEC-detail-pages-v1 §4.3）──
    originDriveMinutes: z.number().int().min(0).max(180).nullable().optional(),
    parkingVehicleClass: z.enum(['car_only', 'van', 'trailer', 'unknown']).optional(),
    russianFrontdeskState: z.enum(['yes', 'no', 'partial', 'unknown']).optional(),
    hotWaterState: z.enum(['all_day', 'limited', 'unknown']).optional(),
    translations: z
      .array(
        z.object({
          locale: z.enum(['zh-CN', 'ru-RU', 'kk-KZ']),
          parkingNote: z.string().max(160).nullable().optional(),
          depositNote: z.string().max(240).nullable().optional(),
        }),
      )
      .max(3)
      .optional(),
  });

  app.get('/admin/merchants/:id/hotel-profile', { schema: { params: merchantPathParams } }, async (request, reply) => {
    requirePermission(request, 'admin.merchant.read');
    const params = request.params as z.infer<typeof merchantPathParams>;
    const profile = await deps.repositories.hotelProfiles.get(params.id);
    return reply.send(envelope(request, { profile }));
  });

  app.put(
    '/admin/merchants/:id/hotel-profile',
    { schema: { params: merchantPathParams, body: hotelProfileBodySchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof hotelProfileBodySchema>;
      const profile = await deps.repositories.hotelProfiles.upsert({
        merchantId: params.id,
        updatedBy: actor.staffUserId,
        ...body,
      });
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.hotel_profile.update',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: null,
        afterData: { ...body },
      });
      return reply.send(envelope(request, { profile }));
    },
  );

  // ── 商户详情档案（ARCH_SPEC-detail-pages-v1 §4.2）──────────────────────
  app.get(
    '/admin/merchants/:id/detail-profile',
    { schema: { params: merchantPathParams } },
    async (request, reply) => {
      requirePermission(request, 'admin.merchant.read');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const profile = await deps.repositories.merchantDetailProfiles.get(params.id);
      return reply.send(envelope(request, { profile }));
    },
  );

  app.put(
    '/admin/merchants/:id/detail-profile',
    { schema: { params: merchantPathParams, body: adminApi.adminMerchantDetailProfileInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminMerchantDetailProfileInputSchema>;
      const profile = await deps.repositories.merchantDetailProfiles.upsert({
        merchantId: params.id,
        updatedBy: actor.staffUserId,
        ...(body.halalLevel !== undefined ? { halalLevel: body.halalLevel } : {}),
        ...(body.halalEvidenceRef !== undefined ? { halalEvidenceRef: body.halalEvidenceRef } : {}),
        ...(body.largeTableCapacity !== undefined ? { largeTableCapacity: body.largeTableCapacity } : {}),
        ...(body.russianMenuState !== undefined ? { russianMenuState: body.russianMenuState } : {}),
        ...(body.cardPaymentState !== undefined ? { cardPaymentState: body.cardPaymentState } : {}),
        ...(body.originDriveMinutes !== undefined ? { originDriveMinutes: body.originDriveMinutes } : {}),
        ...(body.metricsVerifiedAt !== undefined
          ? { metricsVerifiedAt: body.metricsVerifiedAt ? new Date(body.metricsVerifiedAt) : null }
          : {}),
        ...(body.translations !== undefined
          ? {
              translations: body.translations.map((entry) => ({
                locale: entry.locale,
                ...(entry.translatedName !== undefined ? { translatedName: entry.translatedName } : {}),
                ...(entry.routeHint !== undefined ? { routeHint: entry.routeHint } : {}),
                ...(entry.checkoutDisclosure !== undefined
                  ? { checkoutDisclosure: entry.checkoutDisclosure }
                  : {}),
              })),
            }
          : {}),
      });
      // 审计只记字段键与状态，不落证照编号、路线提示等正文。
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.detail_profile.update',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: null,
        afterData: { fields: Object.keys(body).sort() },
      });
      return reply.send(envelope(request, { profile }));
    },
  );

  app.post(
    '/admin/merchants/:id/licenses',
    { schema: { params: merchantPathParams, body: adminApi.adminMerchantLicenseInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminMerchantLicenseInputSchema>;
      const licenseId = await deps.repositories.merchants.createLicense(params.id, body);
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.license.create',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: null,
        afterData: { licenseId, ...body },
      });
      return reply.send(envelope(request, { licenseId }));
    },
  );
  app.delete(
    '/admin/merchants/:id/licenses/:subId',
    { schema: { params: adminApi.adminMerchantSubPathParams } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof adminApi.adminMerchantSubPathParams>;
      if (!(await deps.repositories.merchants.deleteLicense(params.id, params.subId))) {
        throw new KttError('KTT_1003', '证照不存在');
      }
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.license.delete',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: { licenseId: params.subId },
        afterData: null,
      });
      return reply.send(envelope(request, { deleted: true }));
    },
  );

  app.post(
    '/admin/merchants/:id/deals',
    { schema: { params: merchantPathParams, body: adminApi.adminMerchantDealInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminMerchantDealInputSchema>;
      const dealId = await deps.repositories.merchants.createDeal(params.id, body);
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.deal.create',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: null,
        afterData: { dealId, ...body },
      });
      return reply.send(envelope(request, { dealId }));
    },
  );
  app.delete(
    '/admin/merchants/:id/deals/:subId',
    { schema: { params: adminApi.adminMerchantSubPathParams } },
    async (request, reply) => {
      requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof adminApi.adminMerchantSubPathParams>;
      if (!(await deps.repositories.merchants.deleteDeal(params.id, params.subId))) {
        throw new KttError('KTT_1003', '团购券不存在');
      }
      return reply.send(envelope(request, { deleted: true }));
    },
  );

  app.post(
    '/admin/merchants/:id/highlights',
    { schema: { params: merchantPathParams, body: adminApi.adminMerchantHighlightInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminMerchantHighlightInputSchema>;
      const highlightId = await deps.repositories.merchants.createHighlight(params.id, body);
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.highlight.create',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: null,
        afterData: { highlightId, ...body },
      });
      return reply.send(envelope(request, { highlightId }));
    },
  );
  app.delete(
    '/admin/merchants/:id/highlights/:subId',
    { schema: { params: adminApi.adminMerchantSubPathParams } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof adminApi.adminMerchantSubPathParams>;
      if (!(await deps.repositories.merchants.deleteHighlight(params.id, params.subId))) {
        throw new KttError('KTT_1003', '推荐项不存在');
      }
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.merchant.highlight.delete',
        resourceType: 'merchant',
        resourceId: params.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: { highlightId: params.subId },
        afterData: null,
      });
      return reply.send(envelope(request, { deleted: true }));
    },
  );

  /** GET /admin/merchants/:id/full —— 商家 8 组维度完整档案（后台详情用）。 */
  app.get(
    '/admin/merchants/:id/full',
    { schema: { params: merchantPathParams } },
    async (request, reply) => {
      requirePermission(request, 'admin.merchant.read');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const profile = await deps.repositories.merchants.findFullById(params.id);
      if (!profile) throw new KttError('KTT_1003', '商家不存在');
      return reply.send(envelope(request, profile));
    },
  );

  // ── 重构 v2 §5.1.3：推广后台（RBAC + 幂等 + 审计） ─────────────────────────
  app.get(
    '/admin/promotions',
    { schema: { querystring: adminApi.adminPromotionListQuerySchema } },
    async (request, reply) => {
      requirePermission(request, 'admin.promotion.read');
      const query = request.query as z.infer<typeof adminApi.adminPromotionListQuerySchema>;
      const page = await deps.promotion.listAdmin({
        status: query.status,
        placement: query.placement,
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
        cursor: query.cursor ?? null,
        pageSize: query.pageSize ?? 20,
      });
      return reply.send(
        envelope(request, {
          items: page.items.map((item) => ({
            id: item.id,
            campaignCode: item.campaignCode,
            advertiserName: item.advertiserName,
            placement: item.placement,
            status: item.status,
            targetType: item.targetType,
            targetValue: item.targetValue,
            imageUrl: item.imageUrl,
            merchantId: item.merchantId,
            sourcePlatformCode: item.sourcePlatformCode,
            priority: item.priority,
            startsAt: item.startsAt.toISOString(),
            endsAt: item.endsAt.toISOString(),
            version: item.version,
            createdAt: item.createdAt.toISOString(),
            updatedAt: item.updatedAt.toISOString(),
          })),
          nextCursor: page.nextCursor,
        }),
      );
    },
  );

  app.post(
    '/admin/promotions',
    { schema: { body: adminApi.adminPromotionCreateInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.promotion.write');
      const body = request.body as z.infer<typeof adminApi.adminPromotionCreateInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'createAdminPromotion:' + actor.staffUserId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const created = await deps.promotion.create(
            {
              campaignCode: body.campaignCode,
              advertiserName: body.advertiserName,
              placement: body.placement,
              targetType: body.targetType,
              targetValue: body.targetValue,
              imageUrl: body.imageUrl ?? null,
              merchantId: body.merchantId ?? null,
              sourcePlatformCode: body.sourcePlatformCode ?? null,
              priority: body.priority ?? 100,
              startsAt: new Date(body.startsAt),
              endsAt: new Date(body.endsAt),
              translations: body.translations.map((t) => ({
                locale: t.locale,
                sponsorLabel: t.sponsorLabel,
                title: t.title,
                subtitle: t.subtitle ?? null,
                ctaLabel: t.ctaLabel,
              })),
            },
            { actorId: actor.staffUserId, requestId: request.requestId, ipHash: null },
          );
          return { status: 200, body: envelope(request, { promotion: promotionViewFrom(created) }), resourceId: created.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.patch(
    '/admin/promotions/:id',
    { schema: { params: merchantPathParams, body: adminApi.adminPromotionPatchInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.promotion.write');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminPromotionPatchInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'patchAdminPromotion:' + actor.staffUserId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const updated = await deps.promotion.patch(
            params.id,
            {
              version: body.version,
              ...(body.advertiserName !== undefined ? { advertiserName: body.advertiserName } : {}),
              ...(body.placement !== undefined ? { placement: body.placement } : {}),
              ...(body.targetType !== undefined ? { targetType: body.targetType } : {}),
              ...(body.targetValue !== undefined ? { targetValue: body.targetValue } : {}),
              ...(body.imageUrl !== undefined ? { imageUrl: body.imageUrl } : {}),
              ...(body.merchantId !== undefined ? { merchantId: body.merchantId } : {}),
              ...(body.sourcePlatformCode !== undefined ? { sourcePlatformCode: body.sourcePlatformCode } : {}),
              ...(body.priority !== undefined ? { priority: body.priority } : {}),
              ...(body.startsAt !== undefined ? { startsAt: new Date(body.startsAt) } : {}),
              ...(body.endsAt !== undefined ? { endsAt: new Date(body.endsAt) } : {}),
              ...(body.translations !== undefined
                ? {
                    translations: body.translations.map((t) => ({
                      locale: t.locale,
                      sponsorLabel: t.sponsorLabel,
                      title: t.title,
                      subtitle: t.subtitle ?? null,
                      ctaLabel: t.ctaLabel,
                    })),
                  }
                : {}),
            },
            { actorId: actor.staffUserId, requestId: request.requestId, ipHash: null },
          );
          return { status: 200, body: envelope(request, { promotion: promotionViewFrom(updated) }), resourceId: updated.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.delete(
    '/admin/promotions/:id',
    { schema: { params: merchantPathParams, body: adminApi.adminPromotionDeleteInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.promotion.write');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const archived = await deps.promotion.archive(params.id, {
        actorId: actor.staffUserId,
        requestId: request.requestId,
        ipHash: null,
      });
      return reply.send(envelope(request, { status: archived.status === 'archived' ? 'archived' : archived.status }));
    },
  );

  /** GET /admin/merchant-categories —— 三级类目字典（后台筛选用）。 */
  app.get('/admin/merchant-categories', async (request, reply) => {
    requirePermission(request, 'admin.merchant.read');
    const items = await deps.repositories.merchants.listCategories();
    return reply.send(envelope(request, { items }));
  });

  app.post(
    '/admin/merchants',
    { schema: { body: adminApi.adminMerchantCreateInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const body = request.body as z.infer<typeof adminApi.adminMerchantCreateInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'createAdminMerchant:' + actor.staffUserId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const result = await deps.merchant.merchantService.createMerchant({
            actorId: actor.staffUserId,
            requestId: request.requestId,
            ipHash: null,
            data: {
              category: body.category,
              // 新调用方只传三级类目，旧枚举由服务层按一级前缀派生。
              categoryCode: body.categoryCode,
              legalName: body.legalName,
              displayName: body.displayName,
              addressText: body.addressText,
              longitude: body.longitude ?? null,
              latitude: body.latitude ?? null,
              priceBand: body.priceBand ?? null,
              contactPhone: body.contactPhone,
              halal: body.halal,
              supportsKazakh: body.supportsKazakh,
              supportsRussian: body.supportsRussian,
              parkingTags: body.parkingTags,
              featureTags: body.featureTags,
              translations: body.translations,
              initialStaff: body.initialStaff,
            },
          });
          const merchant = { ...merchantCardFrom(result.merchant, body.translations), version: result.merchant.version };
          return {
            status: 200,
            body: envelope(request, result.staffUser ? { merchant, staffUser: result.staffUser } : { merchant }),
            resourceId: result.merchant.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.patch(
    '/admin/merchants/:id',
    { schema: { params: merchantPathParams, body: adminApi.adminMerchantPatchInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminMerchantPatchInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'patchAdminMerchant:' + actor.staffUserId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const updated = await deps.merchant.merchantService.patchMerchant({
            actorId: actor.staffUserId,
            requestId: request.requestId,
            ipHash: null,
            merchantId: params.id,
            patch: {
              legalName: body.legalName,
              displayName: body.displayName,
              addressText: body.addressText,
              longitude: body.longitude,
              latitude: body.latitude,
              priceBand: body.priceBand,
              contactPhone: body.contactPhone,
              halal: body.halal,
              supportsKazakh: body.supportsKazakh,
              supportsRussian: body.supportsRussian,
              parkingTags: body.parkingTags,
              featureTags: body.featureTags,
              verificationStatus: body.verificationStatus,
              status: body.status,
              categoryCode: body.categoryCode,
              nameRu: body.nameRu,
              nameKk: body.nameKk,
              aliases: body.aliases,
              branchName: body.branchName,
              province: body.province,
              city: body.city,
              district: body.district,
              businessArea: body.businessArea,
              floor: body.floor,
              shopNo: body.shopNo,
              avgPriceFen: body.avgPriceFen,
              acceptsAlipay: body.acceptsAlipay,
              acceptsWechat: body.acceptsWechat,
              acceptsCash: body.acceptsCash,
              acceptsCard: body.acceptsCard,
              invoiceSupported: body.invoiceSupported,
              reservationSupported: body.reservationSupported,
              introZh: body.introZh,
              introRu: body.introRu,
              introKk: body.introKk,
              confidence: body.confidence,
              translations: body.translations,
              version: body.version,
            },
          });
          // 营业时间与设施是关联表：整表替换，失败则整个请求回滚（由事务边界保证）。
          if (body.facilities !== undefined) {
            await deps.repositories.merchants.replaceFacilities(params.id, body.facilities);
          }
          if (body.businessHours !== undefined) {
            await deps.repositories.merchants.replaceBusinessHours(
              params.id,
              body.businessHours.map((item) => ({
                weekday: item.weekday,
                isClosed: item.isClosed,
                openTime: item.openTime ?? null,
                closeTime: item.closeTime ?? null,
              })),
            );
          }
          const merchant = {
            ...merchantCardFrom(updated, body.translations ?? []),
            version: updated.version,
            verificationStatus: updated.verificationStatus,
            status: updated.status,
          };
          return { status: 200, body: envelope(request, { merchant }), resourceId: updated.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.delete(
    '/admin/merchants/:id',
    { schema: { params: merchantPathParams, body: adminApi.adminMerchantDeleteInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminMerchantDeleteInputSchema>;
      const archived = await deps.merchant.merchantService.archiveMerchant({
        actorId: actor.staffUserId,
        requestId: request.requestId,
        ipHash: null,
        merchantId: params.id,
        reason: body.reason,
      });
      return reply.send(envelope(request, { status: archived.status === 'archived' ? 'archived' : archived.status }));
    },
  );

  /**
   * POST /admin/merchants/batch-review —— 批量复核导入商家。
   * 逐条复用 patchMerchant（保留乐观锁与审计日志），单条失败不影响其余。
   */
  app.post(
    '/admin/merchants/batch-review',
    { schema: { body: adminApi.adminMerchantBatchReviewInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const body = request.body as z.infer<typeof adminApi.adminMerchantBatchReviewInputSchema>;
      let approved = 0;
      let rejected = 0;
      const failed: Array<{ merchantId: string; code: string }> = [];
      for (const merchantId of body.merchantIds) {
        try {
          // 批量复核必须带上当前版本：patchMerchant 走乐观锁，缺 version 会直接类型不通过/冲突。
          const current = await deps.repositories.merchants.findById(merchantId);
          if (!current) {
            failed.push({ merchantId, code: 'KTT_1003' });
            continue;
          }
          await deps.merchant.merchantService.patchMerchant({
            actorId: actor.staffUserId,
            requestId: request.requestId,
            ipHash: null,
            merchantId,
            patch: {
              version: current.version,
              ...(body.action === 'approve'
                ? { status: 'active', verificationStatus: 'active' }
                : { status: 'archived', verificationStatus: 'suspended' }),
            },
          });
          if (body.action === 'approve') approved += 1;
          else rejected += 1;
        } catch (error) {
          failed.push({
            merchantId,
            code: error instanceof KttError ? error.code : 'KTT_9000',
          });
        }
      }
      return reply.send(envelope(request, { approved, rejected, failed }));
    },
  );

  // ── §7.5 运营后台：订单 / 派单 / 商品池 / 目录作业 / 对话 / 看板 / 审计 ──────────────

  app.get('/admin/orders', { schema: { querystring: adminApi.adminOrderListQuerySchema } }, async (request, reply) => {
    requirePermission(request, 'admin.order.read');
    const query = request.query as z.infer<typeof adminApi.adminOrderListQuerySchema>;
    const page = await deps.repositories.adminRead.listOrders({
      type: query.type,
      ...(query.status !== undefined ? { status: query.status } : {}),
      ...(query.merchantId !== undefined ? { merchantId: query.merchantId } : {}),
      ...(query.from !== undefined ? { from: query.from } : {}),
      ...(query.to !== undefined ? { to: query.to } : {}),
      cursor: query.cursor ?? null,
    });
    return reply.send(
      envelope(request, {
        items: page.items.map((item) => ({ ...item, createdAt: item.createdAt.toISOString() })),
        nextCursor: page.nextCursor,
      }),
    );
  });

  // ── P2-01 住宿评价审核 ─────────────────────────────────────────────
  app.get('/admin/hotel-reviews', async (request, reply) => {
    requirePermission(request, 'admin.merchant.read');
    const query = request.query as { status?: string; limit?: string };
    const status = query.status === 'published' || query.status === 'hidden' ? query.status : 'pending';
    const limit = Math.min(Math.max(Number(query.limit ?? 50), 1), 100);
    const items = await deps.stay.reviews.listForModeration({ status, limit });
    return reply.send(
      envelope(request, {
        status,
        items: items.map((item) => ({
          reviewId: item.id,
          orderId: item.orderId,
          merchantId: item.merchantId,
          ratings: item.ratings,
          tags: item.tags,
          text: item.text,
          status: item.status,
          createdAt: item.createdAt ? item.createdAt.toISOString() : null,
        })),
      }),
    );
  });

  app.post(
    '/admin/hotel-reviews/:id/moderate',
    {
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          action: z.enum(['publish', 'hide']),
          reason: z.string().max(200).optional(),
        }),
      },
    },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.merchant.write');
      const params = request.params as { id: string };
      const body = request.body as { action: 'publish' | 'hide'; reason?: string };
      const review = await deps.stay.reviews.moderate({
        reviewId: params.id,
        action: body.action,
        reason: body.reason ?? null,
        staffUserId: actor.staffUserId,
      });
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.hotel_review.moderate',
        resourceType: 'hotel_order_review',
        resourceId: review.id,
        requestId: request.requestId,
        ipHash: null,
        beforeData: { status: 'pending' },
        afterData: { status: review.status, reason: body.reason ?? null },
      });
      return reply.send(envelope(request, { review: { reviewId: review.id, status: review.status } }));
    },
  );

  // P2-06：手动/定时触发「离店日已过自动完成」。
  app.post('/admin/hotel/auto-complete', async (request, reply) => {
    requirePermission(request, 'admin.order.override');
    const completed = await deps.stay.orders.autoCompleteDueOrders(100);
    return reply.send(envelope(request, { completed }));
  });

  // P1-09：库存健康（未来 N 天缺行 / 不可售 / 超 12h 未更新）。
  app.get('/admin/hotel/inventory-health', async (request, reply) => {
    requirePermission(request, 'admin.merchant.read');
    const raw = Number((request.query as { days?: string }).days ?? 30);
    const days = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), 60) : 30;
    const items = await deps.repositories.adminRead.hotelInventoryHealth(days);
    return reply.send(
      envelope(request, {
        days,
        items: items.map((item) => ({
          ...item,
          lastUpdatedAt: item.lastUpdatedAt ? item.lastUpdatedAt.toISOString() : null,
        })),
      }),
    );
  });

  // P1-10：漏斗指标（下单状态分布 + 评价数 + 关键埋点）。
  app.get('/admin/hotel/metrics', async (request, reply) => {
    requirePermission(request, 'admin.analytics.read');
    const query = request.query as { from?: string; to?: string };
    const to = query.to ?? new Date().toISOString().slice(0, 10);
    const from = query.from ?? new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
    const metrics = await deps.repositories.adminRead.hotelFunnelMetrics({ from, to });
    return reply.send(envelope(request, { from, to, ...metrics }));
  });

  app.post(
    '/admin/hotel-orders/:id/override',
    { schema: { params: orderPathParams, body: adminApi.adminHotelOrderOverrideInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.order.override');
      const params = request.params as z.infer<typeof orderPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminHotelOrderOverrideInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'adminHotelOrderOverride:' + actor.staffUserId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const order = await deps.stay.orders.adminOverride({
            orderId: params.id,
            action: body.action,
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

  app.get('/admin/dispatch-tasks', { schema: { querystring: adminApi.adminDispatchListQuerySchema } }, async (request, reply) => {
    requirePermission(request, 'admin.dispatch.assign');
    const query = request.query as z.infer<typeof adminApi.adminDispatchListQuerySchema>;
    const page = await deps.repositories.adminRead.listDispatchTasks({
      ...(query.status !== undefined ? { status: query.status } : {}),
      ...(query.merchantId !== undefined ? { merchantId: query.merchantId } : {}),
      ...(query.overdueOnly !== undefined ? { overdueOnly: query.overdueOnly } : {}),
      cursor: query.cursor ?? null,
    });
    return reply.send(
      envelope(request, {
        items: page.items.map((item) => ({
          dispatchTaskId: item.dispatchTaskId,
          shoppingOrderId: item.shoppingOrderId,
          status: item.status,
          assignedMerchantId: item.assignedMerchantId,
          dueAt: item.dueAt ? item.dueAt.toISOString() : null,
          createdAt: item.createdAt.toISOString(),
        })),
        nextCursor: page.nextCursor,
      }),
    );
  });

  app.post(
    '/admin/dispatch-tasks/:id/assign',
    { schema: { params: merchantPathParams, body: adminApi.adminDispatchAssignInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.dispatch.assign');
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminDispatchAssignInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'adminDispatchAssign:' + actor.staffUserId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const task = await deps.shopping.dispatch.assignForAdmin({
            dispatchTaskId: params.id,
            merchantId: body.merchantId,
            staffUserId: body.staffUserId ?? null,
            dueAt: body.dueAt,
            actorId: actor.staffUserId,
            requestId: request.requestId,
          });
          return { status: 200, body: envelope(request, { task: dispatchTaskViewFrom(task) }), resourceId: task.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.get('/admin/products', { schema: { querystring: adminApi.adminProductListQuerySchema } }, async (request, reply) => {
    requirePermission(request, 'admin.catalog.write');
    const query = request.query as z.infer<typeof adminApi.adminProductListQuerySchema>;
    let categoryId: string | undefined;
    if (query.category !== undefined) {
      const category = await deps.repositories.productCategories.findByCode(query.category);
      if (!category) return reply.send(envelope(request, { items: [], nextCursor: null }));
      categoryId = category.id;
    }
    const page = await deps.repositories.products.list({
      ...(query.source !== undefined ? { sourcePlatform: query.source } : {}),
      ...(query.status !== undefined ? { status: query.status } : {}),
      ...(categoryId !== undefined ? { categoryId } : {}),
      ...(query.query !== undefined ? { query: query.query } : {}),
      cursor: query.cursor ?? null,
    });
    return reply.send(
      envelope(request, {
        items: page.items.map((product) => ({
          productId: product.id,
          sourcePlatform: product.sourcePlatform,
          sourceProductId: product.sourceProductId,
          categoryId: product.categoryId,
          titleZh: product.titleZh,
          sourceUrl: product.sourceUrl,
          minPriceFen: product.minPriceFen,
          maxPriceFen: product.maxPriceFen,
          status: product.status,
          lastSyncedAt: product.lastSyncedAt.toISOString(),
        })),
        nextCursor: page.nextCursor,
      }),
    );
  });

  app.patch(
    '/admin/products/:id',
    { schema: { params: productPathParams, body: adminApi.adminProductPatchInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.catalog.write');
      const params = request.params as z.infer<typeof productPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminProductPatchInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'adminPatchProduct:' + actor.staffUserId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const product = await deps.repositories.products.patch(params.id, {
            ...(body.categoryId !== undefined ? { categoryId: body.categoryId } : {}),
            ...(body.status !== undefined ? { status: body.status } : {}),
            ...(body.attributesPatch !== undefined ? { attributesPatch: body.attributesPatch } : {}),
          });
          if (!product) throw new KttError('KTT_1003', '商品不存在');
          return {
            status: 200,
            body: envelope(request, {
              product: {
                productId: product.id,
                sourcePlatform: product.sourcePlatform,
                sourceProductId: product.sourceProductId,
                categoryId: product.categoryId,
                titleZh: product.titleZh,
                sourceUrl: product.sourceUrl,
                minPriceFen: product.minPriceFen,
                maxPriceFen: product.maxPriceFen,
                status: product.status,
                lastSyncedAt: product.lastSyncedAt.toISOString(),
              },
            }),
            resourceId: product.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  // ── 代搜商品详情档案（ARCH_SPEC-detail-pages-v1 §4.4）────────────────
  app.get(
    '/admin/products/:id/detail-profile',
    { schema: { params: productPathParams } },
    async (request, reply) => {
      requirePermission(request, 'admin.catalog.write');
      const params = request.params as z.infer<typeof productPathParams>;
      const detail = await deps.repositories.productDetails.getDetail(params.id);
      if (!detail) throw new KttError('KTT_1003', '商品不存在');
      return reply.send(
        envelope(request, {
          productId: detail.productId,
          profile: detail.profile,
          translations: detail.translations,
          skus: detail.skus,
          attributes: detail.attributes,
          disclosures: detail.disclosures,
        }),
      );
    },
  );

  app.put(
    '/admin/products/:id/detail-profile',
    { schema: { params: productPathParams, body: adminApi.adminProductDetailProfileInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.catalog.write');
      const params = request.params as z.infer<typeof productPathParams>;
      const body = request.body as z.infer<typeof adminApi.adminProductDetailProfileInputSchema>;
      const outcome = await runIdempotent(
        {
          repository: deps.idempotency,
          scope: 'adminProductDetail:' + actor.staffUserId,
          key: idempotencyKeyOf(request),
          request,
          body,
        },
        async () => {
          const detail = await deps.repositories.productDetails.upsertDetail({
            productId: params.id,
            updatedBy: actor.staffUserId,
            ...(body.sourceItemRef !== undefined ? { sourceItemRef: body.sourceItemRef } : {}),
            ...(body.sourceAuthorizationStatus !== undefined
              ? { sourceAuthorizationStatus: body.sourceAuthorizationStatus }
              : {}),
            ...(body.sales30d !== undefined ? { sales30d: body.sales30d } : {}),
            ...(body.quoteExpiresAt !== undefined ? { quoteExpiresAt: new Date(body.quoteExpiresAt) } : {}),
            ...(body.freightFen !== undefined ? { freightFen: body.freightFen } : {}),
            ...(body.serviceFeeFen !== undefined ? { serviceFeeFen: body.serviceFeeFen } : {}),
            ...(body.deliveryDaysMin !== undefined ? { deliveryDaysMin: body.deliveryDaysMin } : {}),
            ...(body.deliveryDaysMax !== undefined ? { deliveryDaysMax: body.deliveryDaysMax } : {}),
            ...(body.deliveryPointType !== undefined ? { deliveryPointType: body.deliveryPointType } : {}),
            ...(body.translations !== undefined
              ? {
                  translations: body.translations.map((entry) => ({
                    locale: entry.locale,
                    ...(entry.translatedTitle !== undefined ? { translatedTitle: entry.translatedTitle } : {}),
                    ...(entry.recommendationReason !== undefined
                      ? { recommendationReason: entry.recommendationReason }
                      : {}),
                    ...(entry.deliveryNote !== undefined ? { deliveryNote: entry.deliveryNote } : {}),
                    ...(entry.translationStatus !== undefined
                      ? { translationStatus: entry.translationStatus }
                      : {}),
                  })),
                }
              : {}),
            ...(body.skus !== undefined
              ? {
                  skus: body.skus.map((sku) => ({
                    sourceSkuRef: sku.sourceSkuRef,
                    priceFen: sku.priceFen,
                    stockState: sku.stockState,
                    ...(sku.sortOrder !== undefined ? { sortOrder: sku.sortOrder } : {}),
                    ...(sku.translations !== undefined
                      ? {
                          translations: sku.translations.map((entry) => ({
                            locale: entry.locale,
                            label: entry.label,
                            ...(entry.plainHint !== undefined ? { plainHint: entry.plainHint } : {}),
                          })),
                        }
                      : {}),
                  })),
                }
              : {}),
            ...(body.attributes !== undefined
              ? {
                  attributes: body.attributes.map((attribute) => ({
                    attributeCode: attribute.attributeCode,
                    ...(attribute.sortOrder !== undefined ? { sortOrder: attribute.sortOrder } : {}),
                    values: attribute.values.map((value) => ({
                      locale: value.locale,
                      name: value.name,
                      value: value.value,
                      ...(value.unit !== undefined ? { unit: value.unit } : {}),
                    })),
                  })),
                }
              : {}),
            ...(body.disclosures !== undefined
              ? {
                  disclosures: body.disclosures.map((disclosure) => ({
                    disclosureCode: disclosure.disclosureCode,
                    requiredAck: disclosure.requiredAck,
                    ...(disclosure.sortOrder !== undefined ? { sortOrder: disclosure.sortOrder } : {}),
                    texts: disclosure.texts.map((text) => ({ locale: text.locale, text: text.text })),
                  })),
                }
              : {}),
          });
          if (!detail) throw new KttError('KTT_1003', '商品不存在');
          await deps.repositories.auditLogs.append({
            actorType: 'staff',
            actorId: actor.staffUserId,
            action: 'admin.product.detail_profile.update',
            resourceType: 'product',
            resourceId: params.id,
            requestId: request.requestId,
            ipHash: null,
            beforeData: null,
            afterData: { fields: Object.keys(body).sort() },
          });
          return {
            status: 200,
            body: envelope(request, {
              productId: detail.productId,
              profile: detail.profile,
              translations: detail.translations,
              skus: detail.skus,
              attributes: detail.attributes,
              disclosures: detail.disclosures,
            }),
            resourceId: params.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.post(
    '/admin/catalog/sync-jobs',
    { schema: { body: adminApi.adminCatalogSyncJobInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.catalog.write');
      const body = request.body as z.infer<typeof adminApi.adminCatalogSyncJobInputSchema>;
      await deps.catalog.assertSyncJobAllowed({ source: body.source, mode: body.mode });
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'adminCatalogSyncJob:' + actor.staffUserId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const jobId = await deps.repositories.jobs.enqueue({
            jobType: CATALOG_SYNC_JOB_TYPE,
            payload: { source: body.source, scope: body.scope, mode: body.mode },
            dedupeKey: body.source + ':' + body.scope + ':' + body.mode,
            priority: 100,
          });
          return { status: 200, body: envelope(request, { jobId, status: 'queued' }), resourceId: jobId };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.post(
    '/admin/catalog/reindex-jobs',
    { schema: { body: adminApi.adminCatalogReindexInputSchema } },
    async (request, reply) => {
      requirePermission(request, 'admin.catalog.write');
      const body = request.body as z.infer<typeof adminApi.adminCatalogReindexInputSchema>;
      const scopeKey = body.productIds && body.productIds.length > 0 ? 'ids:' + [...body.productIds].sort().join(',') : 'all';
      const jobId = await deps.repositories.jobs.enqueue({
        jobType: CATALOG_REINDEX_JOB_TYPE,
        payload: {
          locale: body.locale ?? null,
          productIds: body.productIds ?? null,
          changedOnly: body.changedOnly,
        },
        dedupeKey: 'reindex|' + (body.locale ?? 'all') + '|' + scopeKey,
        priority: 100,
      });
      return reply.send(envelope(request, { jobId }));
    },
  );

  app.get(
    '/admin/conversations',
    { schema: { querystring: adminApi.adminConversationListQuerySchema } },
    async (request, reply) => {
      requirePermission(request, 'admin.conversation.read');
      const query = request.query as z.infer<typeof adminApi.adminConversationListQuerySchema>;
      const page = await deps.repositories.adminRead.listConversations({
        ...(query.intent !== undefined ? { intent: query.intent } : {}),
        ...(query.outcome !== undefined ? { outcome: query.outcome } : {}),
        ...(query.locale !== undefined ? { locale: query.locale } : {}),
        ...(query.from !== undefined ? { from: query.from } : {}),
        ...(query.to !== undefined ? { to: query.to } : {}),
        cursor: query.cursor ?? null,
      });
      return reply.send(
        envelope(request, {
          items: page.items.map((item) => ({
            conversationId: item.conversationId,
            visitorId: item.visitorId,
            locale: item.locale,
            state: item.state,
            status: item.status,
            lastIntent: item.lastIntent,
            effective: item.effective,
            startedAt: item.startedAt.toISOString(),
          })),
          nextCursor: page.nextCursor,
        }),
      );
    },
  );

  app.get(
    '/admin/conversations/:id',
    { schema: { params: conversationPathParams } },
    async (request, reply) => {
      const actor = requirePermission(request, 'admin.conversation.read');
      const params = request.params as z.infer<typeof conversationPathParams>;
      const detail = await deps.repositories.adminRead.getConversationDetail(params.id);
      if (!detail) throw new KttError('KTT_1003', '会话不存在');
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'admin.conversation.view',
        resourceType: 'conversation',
        resourceId: detail.conversation.conversationId,
        requestId: request.requestId,
        ipHash: null,
        beforeData: null,
        afterData: { messageCount: detail.messages.length },
      });
      return reply.send(
        envelope(request, {
          conversation: {
            conversationId: detail.conversation.conversationId,
            visitorId: detail.conversation.visitorId,
            locale: detail.conversation.locale,
            state: detail.conversation.state,
            status: detail.conversation.status,
            startedAt: detail.conversation.startedAt.toISOString(),
          },
          messages: detail.messages.map((message) => ({
            messageId: message.messageId,
            role: message.role,
            redactedText: redactSensitiveText(message.contentText),
            createdAt: message.createdAt.toISOString(),
          })),
          intentEvents: detail.intentEvents.map((event) => ({
            intent: event.intent,
            confidence: event.confidence,
            outcome: event.outcome,
            createdAt: event.createdAt.toISOString(),
          })),
          linkedOrders: detail.linkedOrders,
        }),
      );
    },
  );

  app.get(
    '/admin/analytics/overview',
    { schema: { querystring: adminApi.adminAnalyticsOverviewQuerySchema } },
    async (request, reply) => {
      requirePermission(request, 'admin.analytics.read');
      const query = request.query as z.infer<typeof adminApi.adminAnalyticsOverviewQuerySchema>;
      const filter = {
        from: query.from,
        to: query.to,
        ...(query.locale !== undefined ? { locale: query.locale } : {}),
        ...(query.channel !== undefined ? { channel: query.channel } : {}),
        ...(query.merchantCategory !== undefined ? { merchantCategory: query.merchantCategory } : {}),
      };
      const cacheKey = JSON.stringify(filter);
      const cached = analyticsCache.get(cacheKey);
      const now = Date.now();
      const overview =
        cached && now - cached.at < ANALYTICS_CACHE_TTL_MS
          ? cached.value
          : await deps.repositories.adminRead.analyticsOverview(filter);
      if (!cached || now - cached.at >= ANALYTICS_CACHE_TTL_MS) analyticsCache.set(cacheKey, { at: now, value: overview });
      // 智能层 v1 §7.6：影子决策聚合（与主看板同区间；只含比率，不含明细）。
      const xiaoerShadow = await deps.repositories.xiaoerShadow.summarize(filter.from, filter.to);
      return reply.send(
        envelope(request, {
          ...overview,
          aggregatedAt: overview.aggregatedAt.toISOString(),
          xiaoerShadow,
        }),
      );
    },
  );

  /**
   * Phase 4：商户语义检索影子差异聚合（只读）。
   * 与主看板同区间；返回受控枚举分布与比率，不含任何明细或原文。
   */
  app.get(
    '/admin/analytics/merchant-search-shadow',
    { schema: { querystring: adminApi.adminMerchantSearchShadowQuerySchema } },
    async (request, reply) => {
      requirePermission(request, 'admin.analytics.read');
      const query = request.query as z.infer<typeof adminApi.adminMerchantSearchShadowQuerySchema>;
      const summary = await deps.repositories.merchantSearchShadow.summarize(query.from, query.to);
      return reply.send(envelope(request, summary));
    },
  );

  /**
   * 后台一键翻译（ARCH_SPEC v1.0.8 / 任务 27）：中文字段 → ru-RU / kk-KZ。
   * 仅回填表单，**不落库**；缺 Key / 上游不可用必须显式失败（KTT_2401），不得静默返回原文。
   */
  app.post(
    '/admin/translations',
    { schema: { body: adminApi.adminTranslateInputSchema } },
    async (request, reply) => {
      requirePermission(request, 'admin.merchant.write');
      const body = request.body as {
        fields: { displayName: string; summary?: string; addressText?: string };
        targetLocales: Array<'ru-RU' | 'kk-KZ'>;
        sourceLocale: 'zh-CN';
      };
      const items: Array<{ id: string; text: string }> = [
        { id: 'displayName', text: body.fields.displayName },
      ];
      if (body.fields.summary) items.push({ id: 'summary', text: body.fields.summary });
      if (body.fields.addressText) items.push({ id: 'addressText', text: body.fields.addressText });

      let results: Awaited<ReturnType<TranslationPort['translateBatch']>>;
      try {
        results = await deps.translator.translateBatch({
          sourceLocale: body.sourceLocale,
          targets: body.targetLocales,
          items,
        });
      } catch {
        // 契约要求：翻译 Provider 不可用时显式失败，绝不把原文当译文返回。
        throw new KttError('KTT_2401', '翻译服务不可用，请检查翻译 Provider 配置或稍后重试');
      }

      const byId = new Map(results.map((entry) => [entry.id, entry.translations]));
      const translations: Record<string, Record<string, string>> = {};
      for (const locale of body.targetLocales) {
        const picked: Record<string, string> = {};
        for (const field of ['displayName', 'summary', 'addressText'] as const) {
          const value = byId.get(field)?.[locale];
          if (typeof value === 'string' && value.trim().length > 0) picked[field] = value.trim();
        }
        if (picked.displayName) translations[locale] = picked;
      }
      return reply.send(envelope(request, { translations }));
    },
  );

  app.get('/admin/audit-logs', { schema: { querystring: adminApi.adminAuditLogListQuerySchema } }, async (request, reply) => {
    requirePermission(request, 'admin.audit.read');
    const query = request.query as z.infer<typeof adminApi.adminAuditLogListQuerySchema>;
    const page = await deps.repositories.adminRead.listAuditLogs({
      ...(query.actorId !== undefined ? { actorId: query.actorId } : {}),
      ...(query.action !== undefined ? { action: query.action } : {}),
      ...(query.resourceType !== undefined ? { resourceType: query.resourceType } : {}),
      ...(query.from !== undefined ? { from: query.from } : {}),
      ...(query.to !== undefined ? { to: query.to } : {}),
      cursor: query.cursor ?? null,
    });
    return reply.send(
      envelope(request, {
        items: page.items.map((item) => ({ ...item, createdAt: item.createdAt.toISOString() })),
        nextCursor: page.nextCursor,
      }),
    );
  });

  app.get('/admin/visitors', { schema: { querystring: z.object({ cursor: z.string().optional(), pageSize: z.coerce.number().int().min(1).max(100).optional(), q: z.string().uuid().optional() }) } }, async (request, reply) => {
    requirePermission(request, 'admin.visitor.read');
    const query = request.query as { cursor?: string; pageSize?: number; q?: string };
    const page = await deps.repositories.adminRead.listVisitors({
      ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
      ...(query.pageSize !== undefined ? { pageSize: query.pageSize } : {}),
      ...(query.q !== undefined ? { q: query.q } : {}),
    });
    return reply.send(
      envelope(request, {
        items: page.items.map((item) => ({
          ...item,
          createdAt: item.createdAt.toISOString(),
          lastSeenAt: item.lastSeenAt.toISOString(),
        })),
        nextCursor: page.nextCursor,
      }),
    );
  });
}
