/**
 * @ktt/api / routes/public-catalog —— C 端商家检索与详情（ARCH_SPEC §7.3）
 * 只读；不锁库存，不做写副作用。
 */
import { z } from 'zod';
import { KttError, publicApi, uuidSchema } from '@ktt/contracts';
import { computeOpenNowFromRows } from '@ktt/domain-merchant';
import type { Repositories } from '@ktt/db';
import type { MerchantUseCases } from '../bootstrap/merchant.ts';
import type { PromotionUseCases } from '../bootstrap/promotion.ts';
import type { StayUseCases } from '../bootstrap/stay.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { envelope } from '../plugins/errors.ts';

export interface PublicCatalogRouteDeps {
  merchant: MerchantUseCases;
  promotion: PromotionUseCases;
  stay: StayUseCases;
  /** 酒店详情页补充图集与设施：复用后台的完整档案聚合读模型（只读）。 */
  repositories?: Repositories;
}

const merchantPathParams = z.object({ id: uuidSchema });
const merchantDetailQuery = z.object({ locale: publicApi.merchantListQuerySchema.shape.locale });

export async function registerPublicCatalogRoutes(app: AppFastify, deps: PublicCatalogRouteDeps): Promise<void> {
  // ── 重构 v2 §5.1.2：推广投放（每 placement 至多一条生效） ─────────────────
  app.get(
    '/promotions',
    { schema: { querystring: publicApi.promotionListQuerySchema } },
    async (request, reply) => {
      const query = request.query as z.infer<typeof publicApi.promotionListQuerySchema>;
      const campaigns = await deps.promotion.activeForPlacement(query.placement);
      const items = campaigns.map((campaign) => {
        const t = campaign.translations.find((item) => item.locale === query.locale) ?? campaign.translations[0];
        return {
          campaignId: campaign.id,
          placement: campaign.placement,
          sponsorLabel: t?.sponsorLabel ?? campaign.advertiserName,
          title: t?.title ?? campaign.advertiserName,
          ...(t?.subtitle ? { subtitle: t.subtitle } : {}),
          ctaLabel: t?.ctaLabel ?? '',
          ...(campaign.imageUrl ? { imageUrl: campaign.imageUrl } : {}),
          targetType: campaign.targetType,
          targetValue: campaign.targetValue,
        };
      });
      return reply.send(envelope(request, { items }));
    },
  );

  app.get('/merchants', { schema: { querystring: publicApi.merchantListQuerySchema } }, async (request, reply) => {
    const query = request.query as z.infer<typeof publicApi.merchantListQuerySchema>;
    const page = await deps.merchant.queryService.list({
      category: query.category,
      locale: query.locale,
      // 关键词检索：契约里早就有 query 字段，但这里一直没往下传，
      // 导致前台搜索框点了「搜索」永远返回同一批数据（看起来"没反应"）。
      ...(query.query ? { query: query.query } : {}),
      longitude: query.longitude,
      latitude: query.latitude,
      priceBand: query.priceBand,
      halal: query.halal,
      parkingTag: query.parkingTag,
      openNow: query.openNow,
      cursor: query.cursor ?? null,
    });
    return reply.send(envelope(request, { items: page.items, nextCursor: page.nextCursor }));
  });

  app.get(
    '/merchants/:id',
    { schema: { params: merchantPathParams, querystring: merchantDetailQuery } },
    async (request, reply) => {
      const params = request.params as z.infer<typeof merchantPathParams>;
      const query = request.query as z.infer<typeof merchantDetailQuery>;
      const detail = await deps.merchant.queryService.getDetail({ merchantId: params.id, locale: query.locale });
      const { legalName, verificationStatus: _verificationStatus, ...card } = detail.merchant;
      // 酒店详情必须带房型：后台「房态维护」的房型下拉、H5 住宿详情都依赖它（契约 hotelRoomTypes 可选）。
      // 之前只返回 merchant/offerings，导致后台房型下拉永远为空、无法选择。
      const hotelRoomTypes =
        card.category === 'hotel'
          ? (await deps.stay.roomTypes.list({ merchantId: params.id, status: 'active' })).map((roomType) => ({
              roomTypeId: roomType.id,
              code: roomType.code,
              name: roomType.translations.find((item) => item.locale === query.locale)?.name ?? roomType.nameZh,
              capacity: roomType.capacity,
              bedType: roomType.bedType,
              bedCount: roomType.bedCount,
              basePriceFen: roomType.basePriceFen,
              depositFen: roomType.depositFen,
            }))
          : undefined;
      // 详情页通用展示资源：图集、设施、营业时间、菜单/服务、对外电话。
      // 住宿与非住宿都取，字段为空时前端降级；子资源上限见 §3.3。
      let images: string[] = [];
      let facilities: string[] = [];
      let businessHours: Array<{
        weekday: number;
        isClosed: boolean;
        openTime: string | null;
        closeTime: string | null;
      }> = [];
      let specialHours: Array<{
        date: string;
        isClosed: boolean;
        openTime: string | null;
        closeTime: string | null;
        note: string | null;
      }> = [];
      let contactPhonePublic: string | null = null;
      let menuCategories: Array<{ categoryId: string; name: string; sortOrder: number }> = [];
      let offerings = detail.offerings;
      let hotelProfile: {
        merchantId: string;
        checkInTime: string;
        checkOutTime: string;
        depositPolicyCode: string;
        petsPolicyCode: string;
        childrenPolicyCode: string;
        extraBedAvailable: boolean;
        updatedAt: Date | null;
      } | null = null;
      // 详情页场景图集：仅授权图片可上 C 端（ARCH_SPEC-detail-pages-v1 §2.1）。
      let gallery: Array<{
        url: string;
        sceneType: string;
        authorizationStatus: 'authorized';
        caption: string | null;
      }> = [];
      let detailProfile: Record<string, unknown> | undefined;
      /** 营业中：特殊营业日优先于周表；无数据保持 null（契约允许 unknown）。 */
      let openNow: boolean | null = null;

      if (deps.repositories) {
        const full = await deps.repositories.merchants.findFullById(params.id);
        const mediaRows = Array.isArray(full?.media) ? (full.media as Array<Record<string, unknown>>) : [];
        images = mediaRows
          .filter((item) => item.kind === 'cover' || item.kind === 'gallery')
          .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
          .map((item) => String(item.url ?? ''))
          .filter((url) => url.length > 0)
          .slice(0, 20);
        facilities = Array.isArray(full?.facilities) ? (full.facilities as string[]) : [];

        const merchantFull = (full?.merchant ?? {}) as Record<string, unknown>;
        contactPhonePublic =
          typeof merchantFull.contactPhonePublic === 'string' ? merchantFull.contactPhonePublic : null;

        // ── 详情页场景图集：仅授权图片进入 C 端；未授权一律不投影 ──────────
        const captionKey =
          query.locale === 'ru-RU' ? 'caption_ru' : query.locale === 'kk-KZ' ? 'caption_kk' : 'caption_zh';
        gallery = mediaRows
          .filter((item) => item.authorization_status === 'authorized')
          .filter((item) => item.kind === 'cover' || item.kind === 'gallery')
          .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
          .map((item) => ({
            url: String(item.url ?? ''),
            sceneType: String(item.scene_type ?? 'gallery'),
            authorizationStatus: 'authorized' as const,
            caption: item[captionKey] ? String(item[captionKey]) : null,
          }))
          .filter((item) => item.url.length > 0)
          .slice(0, 20);

        // ── 商户详情档案（硬条件 / 驾车分钟 / 结账披露 / 三语路线提示）──────
        if (deps.repositories.merchantDetailProfiles) {
          const profileRow = await deps.repositories.merchantDetailProfiles.get(params.id);
          if (profileRow) {
            const translation =
              profileRow.translations.find((entry) => entry.locale === query.locale) ??
              profileRow.translations.find((entry) => entry.locale === 'zh-CN');
            const ratingRows = Array.isArray((full as Record<string, unknown> | null)?.rating)
              ? ((full as Record<string, unknown>).rating as Array<Record<string, unknown>>)
              : [];
            const ratingRow = ratingRows[0];
            // 详情页 §10：营业中按「特殊营业日 → 周表」实时计算（此前恒为 unknown）。
            const weeklyRows = Array.isArray((full as Record<string, unknown> | null)?.businessHours)
              ? ((full as Record<string, unknown>).businessHours as Array<Record<string, unknown>>).map((row) => ({
                  weekday: Number(row.weekday),
                  openTime: row.open_time ? String(row.open_time).slice(0, 5) : null,
                  closeTime: row.close_time ? String(row.close_time).slice(0, 5) : null,
                  isClosed: row.is_closed === true,
                }))
              : [];
            const specialRows = Array.isArray((full as Record<string, unknown> | null)?.specialHours)
              ? ((full as Record<string, unknown>).specialHours as Array<Record<string, unknown>>).map((row) => ({
                  date: String(row.on_date ?? '').slice(0, 10),
                  openTime: row.open_time ? String(row.open_time).slice(0, 5) : null,
                  closeTime: row.close_time ? String(row.close_time).slice(0, 5) : null,
                  isClosed: row.is_closed === true,
                }))
              : [];
            openNow = computeOpenNowFromRows({
              businessHours: weeklyRows,
              specialHours: specialRows,
              now: new Date(),
            });
            detailProfile = {
              originalName: String(merchantFull.displayName ?? card.displayName),
              translatedName: translation?.translatedName ?? null,
              translationStatus: translation?.translatedName ? 'human' : 'fallback_zh',
              hardConditions: {
                halalLevel: profileRow.halalLevel,
                largeTableCapacity: profileRow.largeTableCapacity,
                russianMenuState: profileRow.russianMenuState,
                cardPaymentState: profileRow.cardPaymentState,
              },
              metrics: {
                pricePerPersonFen:
                  merchantFull.avgPriceFen === null || merchantFull.avgPriceFen === undefined
                    ? null
                    : Number(merchantFull.avgPriceFen),
                driveMinutesFromOrigin: profileRow.originDriveMinutes,
                openState: openNow === true ? 'open' : openNow === false ? 'closed' : 'unknown',
                closesAt: null,
                metricsVerifiedAt: profileRow.metricsVerifiedAt
                  ? profileRow.metricsVerifiedAt.toISOString()
                  : null,
              },
              gallery,
              routeHint: translation?.routeHint ?? null,
              checkoutDisclosure: {
                driverServiceFeeFen: 0,
                payAtStore: profileRow.checkoutMode === 'pay_merchant',
                text: translation?.checkoutDisclosure ?? '',
              },
              facilities,
              reviewsSummary: {
                average:
                  ratingRow && ratingRow.rating_avg !== null && ratingRow.rating_avg !== undefined
                    ? Number(ratingRow.rating_avg)
                    : null,
                sampleCount:
                  ratingRow && ratingRow.review_count !== undefined ? Number(ratingRow.review_count) : 0,
                sourceLabel: 'driver_verified',
              },
            };
          }
        }

        const hoursRows = Array.isArray(full?.businessHours)
          ? (full.businessHours as Array<Record<string, unknown>>)
          : [];
        businessHours = hoursRows.map((row) => ({
          weekday: Number(row.weekday),
          isClosed: row.is_closed === true,
          openTime: row.open_time ? String(row.open_time).slice(0, 5) : null,
          closeTime: row.close_time ? String(row.close_time).slice(0, 5) : null,
        }));

        const specialRows = Array.isArray(full?.specialHours)
          ? (full.specialHours as Array<Record<string, unknown>>)
          : [];
        const fromDate = new Date().toISOString().slice(0, 10);
        const toDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
        specialHours = specialRows
          .map((row) => ({
            date: String(row.on_date).slice(0, 10),
            isClosed: row.is_closed === true,
            openTime: row.open_time ? String(row.open_time).slice(0, 5) : null,
            closeTime: row.close_time ? String(row.close_time).slice(0, 5) : null,
            note: row.note === null || row.note === undefined ? null : String(row.note),
          }))
          .filter((row) => row.date >= fromDate && row.date <= toDate);

        // 非住宿：菜单/服务按三语投影（缺失回退中文）。
        if (card.category !== 'hotel') {
          const offeringRows = await deps.repositories.offerings.listByMerchant(params.id, { status: 'active' });
          offerings = offeringRows.slice(0, 200).map((item) => ({
            offeringId: item.id,
            offeringType: item.offeringType,
            name:
              item.translations.find((entry) => entry.locale === query.locale)?.name ??
              item.translations.find((entry) => entry.locale === 'zh-CN')?.name ??
              item.nameZh,
            description:
              item.translations.find((entry) => entry.locale === query.locale)?.description ??
              item.translations.find((entry) => entry.locale === 'zh-CN')?.description ??
              null,
            priceFen: item.priceFen,
            attributes: item.attributes,
            status: item.status,
            sortOrder: item.sortOrder,
            categoryId: item.menuCategoryId,
          }));
          const categoryRows = await deps.repositories.menuCategories.listByMerchant(params.id);
          menuCategories = categoryRows.map((row) => ({
            categoryId: row.id,
            name: row.nameZh,
            sortOrder: row.sortOrder,
          }));
        }

        if (card.category === 'hotel') {
          hotelProfile = await deps.repositories.hotelProfiles.get(params.id);
        }
      }

      return reply.send(
        envelope(request, {
          merchant: { ...card, legalName, openNow },
          offerings,
          ...(hotelRoomTypes ? { hotelRoomTypes } : {}),
          ...(images.length > 0 ? { images } : {}),
          ...(facilities.length > 0 ? { facilities } : {}),
          ...(businessHours.length > 0 ? { businessHours } : {}),
          ...(specialHours.length > 0 ? { specialHours } : {}),
          ...(menuCategories.length > 0 ? { menuCategories } : {}),
          ...(contactPhonePublic ? { contactPhonePublic } : {}),
          ...(hotelProfile ? { hotelProfile } : {}),
          ...(gallery.length > 0 ? { gallery } : {}),
          ...(detailProfile ? { detailProfile } : {}),
        }),
      );
    },
  );

  /**
   * 商户司机评价分页（ARCH_SPEC-detail-pages-v1 §3.2）。
   * 只返回 published；无评价返回空列表与零样本，不伪造评分。
   * 译文与原文分离：当前无译文时标 original，绝不冒充 AI 译。
   */
  app.get(
    '/merchants/:id/reviews',
    {
      schema: {
        params: merchantPathParams,
        querystring: publicApi.detailReviewQuerySchema,
      },
    },
    async (request, reply) => {
      const params = request.params as z.infer<typeof merchantPathParams>;
      const query = request.query as z.infer<typeof publicApi.detailReviewQuerySchema>;
      if (!deps.repositories) {
        return reply.send(envelope(request, { items: [], nextCursor: null }));
      }
      const page = await deps.repositories.merchantDetailProfiles.listReviews({
        merchantId: params.id,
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
        verified: item.visitEvidenceType !== null,
        createdAt: item.createdAt.toISOString(),
      }));
      return reply.send(envelope(request, { items, nextCursor: page.nextCursor }));
    },
  );

  /**
   * POST /merchants/:id/recommendations:preview —— 小二哥建议（ARCH_SPEC-detail-pages-v1 §3.2）。
   * 首期走确定性规则：只用真实菜单项与价格组合，不生成价格、库存或份量。
   * degraded=true 表示规则结果，不是模型生成。
   */
  app.post(
    '/merchants/:id/recommendations:preview',
    {
      schema: {
        params: merchantPathParams,
        body: publicApi.merchantRecommendationInputSchema,
      },
    },
    async (request, reply) => {
      const params = request.params as z.infer<typeof merchantPathParams>;
      const body = request.body as z.infer<typeof publicApi.merchantRecommendationInputSchema>;
      const offerings = await deps.repositories?.offerings.listByMerchant(params.id, { status: 'active' });
      const priced = (offerings ?? [])
        .filter((item) => item.priceFen !== null && item.priceFen !== undefined)
        .sort((a, b) => (b.priceFen ?? 0) - (a.priceFen ?? 0));

      if (priced.length === 0) {
        return reply.send(
          envelope(request, {
            suggestionText: '',
            suggestedOfferingIds: [],
            degraded: true,
          }),
        );
      }

      const perHeadFen =
        body.budgetFen !== null && body.headcount > 0
          ? Math.floor(body.budgetFen / body.headcount)
          : null;
      const affordable = perHeadFen === null ? priced : priced.filter((item) => (item.priceFen ?? 0) <= perHeadFen);
      const picked = (affordable.length > 0 ? affordable : priced).slice(0, Math.min(3, Math.max(1, body.headcount)));
      const dishCount = Math.max(1, Math.min(picked.length, body.headcount));
      const totalFen = picked.slice(0, dishCount).reduce((sum, item) => sum + (item.priceFen ?? 0), 0);
      const perHeadActual = Math.round(totalFen / Math.max(1, body.headcount));

      const parts = [
        String(body.headcount) + ' 人建议点 ' + String(dishCount) + ' 道，人均约 ¥' + (perHeadActual / 100).toFixed(0),
      ];
      if (perHeadFen !== null) {
        parts.push(perHeadFen >= perHeadActual ? '在预算内' : '略超预算');
      }
      if (body.tasteTags.length > 0) {
        parts.push('可提醒老板：' + body.tasteTags.slice(0, 3).join('、'));
      }

      return reply.send(
        envelope(request, {
          suggestionText: parts.join('；'),
          suggestedOfferingIds: picked.slice(0, dishCount).map((item) => item.id),
          degraded: true,
        }),
      );
    },
  );

  /** GET /detail-contact-config —— 详情页客服电话（数据库配置，按 locale 回退中文）。 */
  app.get(
    '/detail-contact-config',
    { schema: { querystring: z.object({ locale: publicApi.merchantListQuerySchema.shape.locale }) } },
    async (request, reply) => {
      const query = request.query as { locale: 'zh-CN' | 'ru-RU' | 'kk-KZ' };
      const config = await deps.repositories?.detailExtras.getContactConfig(query.locale);
      if (!config) {
        throw new KttError('KTT_9000', '客服电话尚未配置');
      }
      return reply.send(envelope(request, { ...config }));
    },
  );
}
