/**
 * @ktt/api / routes/merchant —— 商家自助后台（ARCH_SPEC §7.4）
 * 三语资料、Offering；写接口要求 Idempotency-Key，profile 使用乐观锁 version。
 * 订阅的领域 CRUD 位于 @ktt/domain-merchant 的 SubscriptionService（§7.4 仅在 GET /merchant/profile 暴露当前订阅）。
 */
import { z } from 'zod';
import { merchantApi } from '@ktt/contracts';
import type { KyselyIdempotencyRepository, Repositories } from '@ktt/db';
import { KttError } from '@ktt/contracts';
import type { MerchantUseCases } from '../bootstrap/merchant.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { envelope } from '../plugins/errors.ts';
import { idempotencyKeyOf, requireMerchantScope } from '../plugins/guards.ts';
import { runIdempotent, sendIdempotentOutcome } from '../plugins/idempotency.ts';
import { merchantProfileMerchantFrom, offeringViewFrom } from './projection.ts';

export interface MerchantRouteDeps {
  merchant: MerchantUseCases;
  idempotency: KyselyIdempotencyRepository;
  repositories: Repositories;
}

const offeringPathParams = z.object({ id: z.string().uuid() });
const menuCategoryPathParams = z.object({ id: z.string().uuid() });
const offeringOf = (body: z.infer<typeof merchantApi.offeringWriteInputSchema>, version?: number) => ({
  type: body.type,
  nameZh: body.nameZh,
  priceFen: body.priceFen ?? null,
  attributes: body.attributes,
  translations: body.translations.map((translation) => ({
    locale: translation.locale,
    name: translation.name,
    description: translation.description ?? null,
  })),
  status: body.status,
  sortOrder: body.sortOrder ?? 0,
  menuCategoryId: body.menuCategoryId ?? null,
  version,
});

export async function registerMerchantRoutes(app: AppFastify, deps: MerchantRouteDeps): Promise<void> {
  app.get('/merchant/profile', async (request, reply) => {
    const { merchantId } = requireMerchantScope(request, 'merchant.profile.read');
    const view = await deps.merchant.merchantService.getProfile({ merchantId });
    return reply.send(
      envelope(request, {
        merchant: merchantProfileMerchantFrom(view.merchant, view.translations),
        translations: view.translations.map((translation) => ({
          locale: translation.locale,
          displayName: translation.displayName,
          summary: translation.summary,
          addressText: translation.addressText,
          notices: translation.notices,
        })),
        subscription: view.subscription
          ? {
              planCode: view.subscription.planCode,
              startsAt: view.subscription.startsAt.toISOString(),
              endsAt: view.subscription.endsAt.toISOString(),
              status: view.subscription.status,
            }
          : null,
      }),
    );
  });

  app.patch(
    '/merchant/profile',
    { schema: { body: merchantApi.merchantProfilePatchInputSchema } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.profile.write');
      const body = request.body as z.infer<typeof merchantApi.merchantProfilePatchInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'patchMerchantProfile:' + merchantId, key: idempotencyKeyOf(request), request, body },
        async () => {
          await deps.merchant.merchantService.updateProfile({
            actorId: actor.staffUserId,
            requestId: request.requestId,
            ipHash: null,
            merchantId,
            patch: {
              contactPhone: body.contactPhone,
              businessHours: body.businessHours,
              featureTags: body.featureTags,
              parkingTags: body.parkingTags,
              halal: body.halal,
              supportsKazakh: body.supportsKazakh,
              supportsRussian: body.supportsRussian,
              priceBand: body.priceBand,
              translations: body.translations,
              version: body.version,
            },
          });
          const view = await deps.merchant.merchantService.getProfile({ merchantId });
          return {
            status: 200,
            body: envelope(request, { merchant: merchantProfileMerchantFrom(view.merchant, view.translations) }),
            resourceId: merchantId,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  // P0-05：菜单/服务列表（后台菜单页依赖）。分类过滤与三语一并返回。
  const offeringListQuerySchema = z.object({
    status: z.enum(['draft', 'pending_review', 'active', 'suspended', 'archived']).optional(),
    categoryId: z.string().uuid().optional(),
  });

  app.get(
    '/merchant/offerings',
    { schema: { querystring: offeringListQuerySchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.profile.read');
      const query = request.query as z.infer<typeof offeringListQuerySchema>;
      const items = await deps.merchant.offeringService.list({
        merchantId,
        ...(query.status ? { status: query.status } : {}),
      });
      const filtered = query.categoryId
        ? items.filter((item) => item.menuCategoryId === query.categoryId)
        : items;
      return reply.send(
        envelope(request, {
          items: filtered.map((item) => ({
            ...offeringViewFrom(item, 'zh-CN'),
            categoryId: item.menuCategoryId,
            translations: item.translations,
          })),
        }),
      );
    },
  );

  app.post(
    '/merchant/offerings',
    { schema: { body: merchantApi.offeringWriteInputSchema } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.offering.write');
      const body = request.body as z.infer<typeof merchantApi.offeringWriteInputSchema>;
      // C1：分类必须属于本商家（防止跨商家引用）；缺省/null 表示未分类。
      if (body.menuCategoryId) {
        await deps.merchant.menuCategoryService.getOwned({ merchantId, categoryId: body.menuCategoryId });
      }
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'createMerchantOffering:' + merchantId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const created = await deps.merchant.offeringService.create({
            actorId: actor.staffUserId,
            requestId: request.requestId,
            ipHash: null,
            merchantId,
            data: offeringOf(body),
          });
          return {
            status: 200,
            body: envelope(request, { offering: offeringViewFrom(created, 'zh-CN') }),
            resourceId: created.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.put(
    '/merchant/offerings/:id',
    { schema: { params: offeringPathParams, body: merchantApi.offeringWriteInputSchema } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.offering.write');
      const params = request.params as z.infer<typeof offeringPathParams>;
      const body = request.body as z.infer<typeof merchantApi.offeringWriteInputSchema>;
      if (body.menuCategoryId) {
        await deps.merchant.menuCategoryService.getOwned({ merchantId, categoryId: body.menuCategoryId });
      }
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'updateMerchantOffering:' + merchantId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const updated = await deps.merchant.offeringService.update({
            actorId: actor.staffUserId,
            requestId: request.requestId,
            ipHash: null,
            merchantId,
            offeringId: params.id,
            data: offeringOf(body, body.version),
          });
          return {
            status: 200,
            body: envelope(request, { offering: offeringViewFrom(updated, 'zh-CN') }),
            resourceId: updated.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  // 软删除：只把 status 置 archived，行与三语内容保留，供历史订单与审计追溯。
  // 重复删除返回同样结果（幂等），不要求 Idempotency-Key。
  app.delete(
    '/merchant/offerings/:id',
    { schema: { params: offeringPathParams } },
    async (request, reply) => {
      const { actor, merchantId } = requireMerchantScope(request, 'merchant.offering.write');
      const params = request.params as z.infer<typeof offeringPathParams>;
      const archived = await deps.merchant.offeringService.archive({
        actorId: actor.staffUserId,
        requestId: request.requestId,
        ipHash: null,
        merchantId,
        offeringId: params.id,
      });
      return reply.send(envelope(request, { offering: offeringViewFrom(archived, 'zh-CN') }));
    },
  );

  // ── P1-01：特殊营业日（按日期覆盖周营业时间）────────────────────────
  const specialHourBodySchema = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    isClosed: z.boolean(),
    openTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/).nullable().optional(),
    closeTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/).nullable().optional(),
    note: z.string().max(200).nullable().optional(),
  });

  app.get('/merchant/special-hours', async (request, reply) => {
    const { merchantId } = requireMerchantScope(request, 'merchant.profile.read');
    const items = await deps.repositories.merchants.listSpecialHours(merchantId);
    return reply.send(envelope(request, { items }));
  });

  app.post(
    '/merchant/special-hours',
    { schema: { body: specialHourBodySchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.profile.write');
      const body = request.body as z.infer<typeof specialHourBodySchema>;
      if (!body.isClosed && (!body.openTime || !body.closeTime)) {
        throw new KttError('KTT_1000', '营业日必须填写开始与结束时间');
      }
      const id = await deps.repositories.merchants.upsertSpecialHour(merchantId, body);
      return reply.send(envelope(request, { specialHourId: id }));
    },
  );

  app.delete(
    '/merchant/special-hours/:id',
    { schema: { params: z.object({ id: z.string().uuid() }) } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.profile.write');
      const params = request.params as { id: string };
      const deleted = await deps.repositories.merchants.deleteSpecialHour(merchantId, params.id);
      if (!deleted) throw new KttError('KTT_1003', '特殊营业日不存在');
      return reply.send(envelope(request, { deleted: true }));
    },
  );

  // ── C1：菜单/服务分类 ──────────────────────────────────────────────
  // 餐饮/休闲/住宿通用；按商家隔离；归档为软删除，同名可在归档后复用。

  app.get('/merchant/menu-categories', async (request, reply) => {
    const { merchantId } = requireMerchantScope(request, 'merchant.profile.read');
    const query = request.query as { includeArchived?: string } | undefined;
    const items = await deps.merchant.menuCategoryService.list({
      merchantId,
      includeArchived: query?.includeArchived === 'true',
    });
    return reply.send(
      envelope(request, {
        items: items.map((item) => ({
          categoryId: item.id,
          nameZh: item.nameZh,
          sortOrder: item.sortOrder,
          status: item.status,
          version: item.version,
        })),
      }),
    );
  });

  app.post(
    '/merchant/menu-categories',
    { schema: { body: merchantApi.menuCategoryWriteInputSchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.offering.write');
      const body = request.body as z.infer<typeof merchantApi.menuCategoryWriteInputSchema>;
      const outcome = await runIdempotent(
        {
          repository: deps.idempotency,
          scope: 'createMenuCategory:' + merchantId,
          key: idempotencyKeyOf(request),
          request,
          body,
        },
        async () => {
          const created = await deps.merchant.menuCategoryService.create({
            merchantId,
            data: {
              nameZh: body.nameZh,
              ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
            },
          });
          return {
            status: 200,
            body: envelope(request, {
              category: {
                categoryId: created.id,
                nameZh: created.nameZh,
                sortOrder: created.sortOrder,
                status: created.status,
                version: created.version,
              },
            }),
            resourceId: created.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.patch(
    '/merchant/menu-categories/:id',
    { schema: { params: menuCategoryPathParams, body: merchantApi.menuCategoryPatchInputSchema } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.offering.write');
      const params = request.params as z.infer<typeof menuCategoryPathParams>;
      const body = request.body as z.infer<typeof merchantApi.menuCategoryPatchInputSchema>;
      const updated = await deps.merchant.menuCategoryService.update({
        merchantId,
        categoryId: params.id,
        data: body,
      });
      return reply.send(
        envelope(request, {
          category: {
            categoryId: updated.id,
            nameZh: updated.nameZh,
            sortOrder: updated.sortOrder,
            status: updated.status,
            version: updated.version,
          },
        }),
      );
    },
  );

  app.delete(
    '/merchant/menu-categories/:id',
    { schema: { params: menuCategoryPathParams } },
    async (request, reply) => {
      const { merchantId } = requireMerchantScope(request, 'merchant.offering.write');
      const params = request.params as z.infer<typeof menuCategoryPathParams>;
      const archived = await deps.merchant.menuCategoryService.archive({
        merchantId,
        categoryId: params.id,
      });
      return reply.send(
        envelope(request, {
          category: {
            categoryId: archived.id,
            nameZh: archived.nameZh,
            sortOrder: archived.sortOrder,
            status: archived.status,
            version: archived.version,
          },
        }),
      );
    },
  );
}
