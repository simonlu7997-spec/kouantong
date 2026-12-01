/**
 * @ktt/api / routes/merchant-hotel —— 商家房态维护（ARCH_SPEC §7.4 PUT /merchant/hotel/inventory）
 * 逐日版本检查；写接口要求 Idempotency-Key。
 */
import { z } from 'zod';
import { merchantApi } from '@ktt/contracts';
import type { KyselyIdempotencyRepository, Repositories } from '@ktt/db';
import { buildInventoryTemplate } from '@ktt/domain-stay';
import type { StayUseCases } from '../bootstrap/stay.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { KttError } from '@ktt/contracts';
import { envelope } from '../plugins/errors.ts';
import { idempotencyKeyOf, requireMerchantScope } from '../plugins/guards.ts';
import { runIdempotent, sendIdempotentOutcome } from '../plugins/idempotency.ts';

export interface MerchantHotelRouteDeps {
  stay: StayUseCases;
  idempotency: KyselyIdempotencyRepository;
  repositories: Repositories;
}

export async function registerMerchantHotelRoutes(app: AppFastify, deps: MerchantHotelRouteDeps): Promise<void> {
  app.put(
    '/merchant/hotel/inventory',
    { schema: { body: merchantApi.inventoryUpdateInputSchema } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.inventory.write');
      const body = request.body as z.infer<typeof merchantApi.inventoryUpdateInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'updateHotelInventory:' + merchantId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const updated = await deps.stay.inventory.updateBatch({
            merchantId,
            staffUserId: actor.staffUserId,
            roomTypeId: body.roomTypeId,
            dates: body.dates.map((day) => ({
              date: day.date,
              totalRooms: day.totalRooms,
              availableRooms: day.availableRooms,
              priceFen: day.priceFen,
              version: day.version,
            })),
          });
          return {
            status: 200,
            body: envelope(request, {
              updated: updated.map((day) => ({
                date: day.inventoryDate,
                totalRooms: day.totalRooms,
                availableRooms: day.availableRooms,
                heldRooms: day.heldRooms,
                priceFen: day.priceFen,
                version: day.version,
              })),
            }),
            resourceId: body.roomTypeId,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  // ── 房型（商家自助）──────────────────────────────────────────────
  // 原先房型只能由运营/种子创建，商家后台没有入口 → 商家把房型当 Offering 建，
  // 房态维护里自然看不到。这里把已有领域能力（RoomTypeService.create/archive）暴露出来。

  const roomTypeTranslationSchema = z.object({
    locale: z.enum(['zh-CN', 'ru-RU', 'kk-KZ']),
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).nullable().optional(),
  });

  const roomTypeWriteSchema = z.object({
    code: z.string().trim().min(1).max(24).regex(/^[A-Za-z0-9_-]+$/),
    nameZh: z.string().trim().min(1).max(80),
    capacity: z.number().int().min(1).max(20),
    bedType: z.string().max(40).nullable().optional(),
    /** Phase 2：床位数；不传/null = 未录入。 */
    bedCount: z.number().int().min(1).max(8).nullable().optional(),
    basePriceFen: z.number().int().min(0).max(100_000_000),
    depositFen: z.number().int().min(0).max(100_000_000).optional(),
    attributes: z.record(z.string(), z.unknown()).optional(),
    status: z.enum(['draft', 'active']).optional(),
    translations: z.array(roomTypeTranslationSchema).max(3),
  });

  const roomTypePathParams = z.object({ id: z.string().uuid() });

  const inventoryQuerySchema = z.object({
    roomTypeId: z.string().uuid(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  });

  const roomTypeView = (room: {
    id: string;
    code: string;
    nameZh: string;
    capacity: number;
    bedType: string | null;
    bedCount: number | null;
    basePriceFen: number;
    depositFen: number;
    status: string;
    translations: Array<{ locale: string; name: string; description: string | null }>;
  }) => ({
    roomTypeId: room.id,
    code: room.code,
    nameZh: room.nameZh,
    capacity: room.capacity,
    bedType: room.bedType,
    bedCount: room.bedCount,
    basePriceFen: room.basePriceFen,
    depositFen: room.depositFen,
    status: room.status,
    translations: room.translations,
  });

  app.get('/merchant/hotel/room-types', async (request, reply) => {
    const { merchantId } = requireMerchantScope(request, 'merchant.profile.read');
    const list = await deps.stay.roomTypes.list({ merchantId });
    return reply.send(envelope(request, { items: list.map(roomTypeView) }));
  });

  app.post(
    '/merchant/hotel/room-types',
    { schema: { body: roomTypeWriteSchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.inventory.write');
      const body = request.body as z.infer<typeof roomTypeWriteSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'createHotelRoomType:' + merchantId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const created = await deps.stay.roomTypes.create({
            merchantId,
            data: {
              code: body.code,
              nameZh: body.nameZh,
              capacity: body.capacity,
              bedType: body.bedType ?? null,
              bedCount: body.bedCount ?? null,
              basePriceFen: body.basePriceFen,
              depositFen: body.depositFen ?? 0,
              attributes: body.attributes ?? {},
              status: body.status ?? 'active',
              translations: body.translations.map((item) => ({
                locale: item.locale,
                name: item.name,
                description: item.description ?? null,
              })),
            },
          });
          return {
            status: 200,
            body: envelope(request, { roomType: roomTypeView(created) }),
            resourceId: created.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  // 停用房型：软删除（status=archived）。重复调用返回同样结果。
  app.delete(
    '/merchant/hotel/room-types/:id',
    { schema: { params: roomTypePathParams } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.inventory.write');
      const params = request.params as z.infer<typeof roomTypePathParams>;
      const archived = await deps.stay.roomTypes.archive({ merchantId, roomTypeId: params.id });
      return reply.send(envelope(request, { roomType: roomTypeView(archived) }));
    },
  );

  // ── 价格方案（P0-16）────────────────────────────────────────────
  // 房型是物理库存池，方案是销售条件（早餐/取消/支付方式/调整价），两者分离。
  const ratePlanTranslationSchema = z.object({
    locale: z.enum(['zh-CN', 'ru-RU', 'kk-KZ']),
    name: z.string().trim().min(1).max(60),
    cancellationSummary: z.string().max(200).nullable().optional(),
  });

  const ratePlanWriteSchema = z.object({
    roomTypeId: z.string().uuid(),
    code: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9_-]+$/),
    mealType: z.enum(['none', 'breakfast']).optional(),
    breakfastCount: z.number().int().min(0).max(8).optional(),
    cancellationPolicyCode: z.enum(['non_refundable', 'free_before_18_local_day_before', 'manual_review']).optional(),
    paymentMode: z.enum(['online_split', 'pay_at_hotel']).optional(),
    priceAdjustmentFen: z.number().int().min(-1_000_000).max(100_000_000).optional(),
    minNights: z.number().int().min(1).max(30).optional(),
    maxNights: z.number().int().min(1).max(30).nullable().optional(),
    translations: z.array(ratePlanTranslationSchema).min(1).max(3),
  });

  const ratePlanPatchSchema = z.object({
    mealType: z.enum(['none', 'breakfast']).optional(),
    breakfastCount: z.number().int().min(0).max(8).optional(),
    cancellationPolicyCode: z.enum(['non_refundable', 'free_before_18_local_day_before', 'manual_review']).optional(),
    paymentMode: z.enum(['online_split', 'pay_at_hotel']).optional(),
    priceAdjustmentFen: z.number().int().min(-1_000_000).max(100_000_000).optional(),
    minNights: z.number().int().min(1).max(30).optional(),
    maxNights: z.number().int().min(1).max(30).nullable().optional(),
    status: z.enum(['active', 'archived']).optional(),
    translations: z.array(ratePlanTranslationSchema).min(1).max(3).optional(),
  });

  const ratePlanQuerySchema = z.object({ roomTypeId: z.string().uuid().optional() });
  const ratePlanPathParams = z.object({ id: z.string().uuid() });

  const ratePlanView = (plan: {
    id: string;
    roomTypeId: string;
    code: string;
    status: string;
    mealType: string;
    breakfastCount: number;
    cancellationPolicyCode: string;
    paymentMode: string;
    priceAdjustmentFen: number;
    minNights: number;
    maxNights: number | null;
    translations: Array<{ locale: string; name: string; cancellationSummary: string | null }>;
  }) => ({
    ratePlanId: plan.id,
    roomTypeId: plan.roomTypeId,
    code: plan.code,
    status: plan.status,
    mealType: plan.mealType,
    breakfastCount: plan.breakfastCount,
    cancellationPolicyCode: plan.cancellationPolicyCode,
    paymentMode: plan.paymentMode,
    priceAdjustmentFen: plan.priceAdjustmentFen,
    minNights: plan.minNights,
    maxNights: plan.maxNights,
    translations: plan.translations,
  });

  app.get(
    '/merchant/hotel/rate-plans',
    { schema: { querystring: ratePlanQuerySchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.profile.read');
      const query = request.query as z.infer<typeof ratePlanQuerySchema>;
      const list = await deps.stay.ratePlans.list({
        merchantId,
        ...(query.roomTypeId ? { roomTypeId: query.roomTypeId } : {}),
      });
      return reply.send(envelope(request, { items: list.map(ratePlanView) }));
    },
  );

  app.post(
    '/merchant/hotel/rate-plans',
    { schema: { body: ratePlanWriteSchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.inventory.write');
      const body = request.body as z.infer<typeof ratePlanWriteSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'createHotelRatePlan:' + merchantId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const created = await deps.stay.ratePlans.create({
            merchantId,
            roomTypeId: body.roomTypeId,
            code: body.code,
            translations: body.translations.map((item) => ({
              locale: item.locale,
              name: item.name,
              cancellationSummary: item.cancellationSummary ?? null,
            })),
            ...(body.mealType ? { mealType: body.mealType } : {}),
            ...(body.breakfastCount !== undefined ? { breakfastCount: body.breakfastCount } : {}),
            ...(body.cancellationPolicyCode ? { cancellationPolicyCode: body.cancellationPolicyCode } : {}),
            ...(body.paymentMode ? { paymentMode: body.paymentMode } : {}),
            ...(body.priceAdjustmentFen !== undefined ? { priceAdjustmentFen: body.priceAdjustmentFen } : {}),
            ...(body.minNights !== undefined ? { minNights: body.minNights } : {}),
            ...(body.maxNights !== undefined ? { maxNights: body.maxNights } : {}),
          });
          return { status: 200, body: envelope(request, { ratePlan: ratePlanView(created) }), resourceId: created.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.patch(
    '/merchant/hotel/rate-plans/:id',
    { schema: { params: ratePlanPathParams, body: ratePlanPatchSchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.inventory.write');
      const params = request.params as z.infer<typeof ratePlanPathParams>;
      const body = request.body as z.infer<typeof ratePlanPatchSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'updateHotelRatePlan:' + merchantId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const updated = await deps.stay.ratePlans.update({
            merchantId,
            id: params.id,
            patch: {
              ...(body.mealType ? { mealType: body.mealType } : {}),
              ...(body.breakfastCount !== undefined ? { breakfastCount: body.breakfastCount } : {}),
              ...(body.cancellationPolicyCode ? { cancellationPolicyCode: body.cancellationPolicyCode } : {}),
              ...(body.paymentMode ? { paymentMode: body.paymentMode } : {}),
              ...(body.priceAdjustmentFen !== undefined ? { priceAdjustmentFen: body.priceAdjustmentFen } : {}),
              ...(body.minNights !== undefined ? { minNights: body.minNights } : {}),
              ...(body.maxNights !== undefined ? { maxNights: body.maxNights } : {}),
              ...(body.status ? { status: body.status } : {}),
              ...(body.translations
                ? {
                    translations: body.translations.map((item) => ({
                      locale: item.locale,
                      name: item.name,
                      cancellationSummary: item.cancellationSummary ?? null,
                    })),
                  }
                : {}),
            },
          });
          return { status: 200, body: envelope(request, { ratePlan: ratePlanView(updated) }), resourceId: updated.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  // P2-02：方案逐日覆盖（节假日差价 / 关闭售卖）。
  const ratePlanPriceQuerySchema = z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  });
  const ratePlanPricePutSchema = z.object({
    rows: z
      .array(
        z.object({
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          adjustmentFen: z.number().int().min(-1_000_000).max(100_000_000),
          closed: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(31),
  });

  app.get(
    '/merchant/hotel/rate-plans/:id/prices',
    { schema: { params: ratePlanPathParams, querystring: ratePlanPriceQuerySchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.profile.read');
      const params = request.params as z.infer<typeof ratePlanPathParams>;
      const query = request.query as z.infer<typeof ratePlanPriceQuerySchema>;
      const items = await deps.stay.ratePlans.prices({
        merchantId,
        ratePlanId: params.id,
        from: query.from,
        to: query.to,
      });
      return reply.send(envelope(request, { items }));
    },
  );

  app.put(
    '/merchant/hotel/rate-plans/:id/prices',
    { schema: { params: ratePlanPathParams, body: ratePlanPricePutSchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.inventory.write');
      const params = request.params as z.infer<typeof ratePlanPathParams>;
      const body = request.body as z.infer<typeof ratePlanPricePutSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'setHotelRatePlanPrices:' + merchantId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const items = await deps.stay.ratePlans.setPrices({
            merchantId,
            ratePlanId: params.id,
            rows: body.rows,
          });
          return { status: 200, body: envelope(request, { items }), resourceId: params.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.delete(
    '/merchant/hotel/rate-plans/:id',
    { schema: { params: ratePlanPathParams } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.inventory.write');
      const params = request.params as z.infer<typeof ratePlanPathParams>;
      const archived = await deps.stay.ratePlans.archive({ merchantId, id: params.id });
      return reply.send(envelope(request, { ratePlan: ratePlanView(archived) }));
    },
  );

  // ── 房态批量模板（P2-05）：预览 / 应用 / 撤销 ─────────────────────
  const batchTemplateSchema = z.object({
    roomTypeId: z.string().uuid(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    totalRooms: z.number().int().min(0).max(10000),
    availableRooms: z.number().int().min(0).max(10000),
    weekdayPriceFen: z.number().int().min(0).max(100_000_000),
    weekendPriceFen: z.number().int().min(0).max(100_000_000),
  });

  app.post(
    '/merchant/hotel/inventory/batch/preview',
    { schema: { body: batchTemplateSchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.profile.read');
      const body = request.body as z.infer<typeof batchTemplateSchema>;
      const room = await deps.stay.roomTypes.list({ merchantId });
      if (!room.some((item) => item.id === body.roomTypeId)) {
        throw new KttError('KTT_1002', '权限不足或资源不属于当前商家');
      }
      const rows = buildInventoryTemplate(body);
      return reply.send(envelope(request, { rows }));
    },
  );

  app.post(
    '/merchant/hotel/inventory/batch',
    { schema: { body: batchTemplateSchema } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.inventory.write');
      const body = request.body as z.infer<typeof batchTemplateSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'batchHotelInventory:' + merchantId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const planned = buildInventoryTemplate(body);
          const before = await deps.stay.inventory.listRange({
            merchantId,
            roomTypeId: body.roomTypeId,
            from: body.from,
            to: body.to,
          });
          const versionByDate = new Map(before.map((row) => [row.inventoryDate, row.version]));
          const updated = await deps.stay.inventory.updateBatch({
            merchantId,
            staffUserId: actor.staffUserId,
            roomTypeId: body.roomTypeId,
            dates: planned.map((row) => ({
              date: row.date,
              totalRooms: row.totalRooms,
              availableRooms: row.availableRooms,
              priceFen: row.priceFen,
              ...(versionByDate.has(row.date) ? { version: versionByDate.get(row.date) } : {}),
            })),
          });
          const batch = await deps.repositories.hotelInventoryBatches.create({
            merchantId,
            roomTypeId: body.roomTypeId,
            fromDate: body.from,
            toDate: body.to,
            beforeRows: before.map((row) => ({
              date: row.inventoryDate,
              totalRooms: row.totalRooms,
              availableRooms: row.availableRooms,
              priceFen: row.priceFen,
              version: row.version,
            })),
            afterRows: updated.map((row) => ({
              date: row.inventoryDate,
              totalRooms: row.totalRooms,
              availableRooms: row.availableRooms,
              priceFen: row.priceFen,
              version: row.version,
            })),
            createdBy: actor.staffUserId,
          });
          await deps.repositories.auditLogs.append({
            actorType: 'staff',
            actorId: actor.staffUserId,
            action: 'merchant.hotel_inventory.batch_apply',
            resourceType: 'hotel_room_type',
            resourceId: body.roomTypeId,
            requestId: request.requestId,
            ipHash: null,
            beforeData: { days: before.length },
            afterData: { batchId: batch.id, days: updated.length, from: body.from, to: body.to },
          });
          return { status: 200, body: envelope(request, { batchId: batch.id, updated }), resourceId: batch.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.post(
    '/merchant/hotel/inventory/batches/:id/undo',
    { schema: { params: z.object({ id: z.string().uuid() }) } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.inventory.write');
      const params = request.params as { id: string };
      const batch = await deps.repositories.hotelInventoryBatches.findById(params.id);
      if (!batch || batch.merchantId !== merchantId) {
        throw new KttError('KTT_1002', '权限不足或资源不属于当前商家');
      }
      if (batch.revertedAt) {
        return reply.send(envelope(request, { reverted: true, alreadyReverted: true }));
      }
      const current = await deps.stay.inventory.listRange({
        merchantId,
        roomTypeId: batch.roomTypeId,
        from: batch.fromDate,
        to: batch.toDate,
      });
      const versionByDate = new Map(current.map((row) => [row.inventoryDate, row.version]));
      const restored = await deps.stay.inventory.updateBatch({
        merchantId,
        staffUserId: actor.staffUserId,
        roomTypeId: batch.roomTypeId,
        dates: batch.beforeRows.map((row) => ({
          date: row.date,
          totalRooms: row.totalRooms,
          availableRooms: row.availableRooms,
          priceFen: row.priceFen,
          ...(versionByDate.has(row.date) ? { version: versionByDate.get(row.date) } : {}),
        })),
      });
      await deps.repositories.hotelInventoryBatches.markReverted(batch.id, new Date());
      await deps.repositories.auditLogs.append({
        actorType: 'staff',
        actorId: actor.staffUserId,
        action: 'merchant.hotel_inventory.batch_undo',
        resourceType: 'hotel_room_type',
        resourceId: batch.roomTypeId,
        requestId: request.requestId,
        ipHash: null,
        beforeData: { batchId: batch.id },
        afterData: { days: restored.length },
      });
      return reply.send(envelope(request, { reverted: true, restored }));
    },
  );

  // ── 房态查询（只读）──────────────────────────────────────────────
  // 后台房态维护原来只有写、没有读：提交前看不到已有房态，看起来"没有房源"。
  app.get(
    '/merchant/hotel/inventory',
    { schema: { querystring: inventoryQuerySchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.profile.read');
      const query = request.query as z.infer<typeof inventoryQuerySchema>;
      const rows = await deps.stay.inventory.listRange({
        merchantId,
        roomTypeId: query.roomTypeId,
        from: query.from,
        to: query.to,
      });
      return reply.send(
        envelope(request, {
          items: rows.map((row) => ({
            date: row.inventoryDate,
            totalRooms: row.totalRooms,
            availableRooms: row.availableRooms,
            heldRooms: row.heldRooms,
            priceFen: row.priceFen,
            version: row.version,
          })),
        }),
      );
    },
  );
}
