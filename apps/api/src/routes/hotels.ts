/**
 * @ktt/api / routes/hotels —— 住宿房态检索（ARCH_SPEC §7.3 GET /hotels/availability）
 *
 * 契约已定义但 Task 9 只交付了领域层：这里按 §7.3 接线。只读、不锁库存（§7.3）。
 * 组合 merchant（三语商家卡片）+ stay（房型 / 日库存）两个领域用例，不含业务写副作用。
 */
import { KttError, kttCalendarDate, publicApi } from '@ktt/contracts';
import { enumerateNights } from '@ktt/domain-stay';
import type { Repositories } from '@ktt/db';
import { z } from 'zod';
import type { MerchantUseCases } from '../bootstrap/merchant.ts';
import type { StayUseCases } from '../bootstrap/stay.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { envelope } from '../plugins/errors.ts';

export interface HotelAvailabilityRouteDeps {
  merchant: MerchantUseCases;
  stay: StayUseCases;
  /** 酒店详情投影需要档案、媒体、设施与评价聚合（只读）。 */
  repositories: Repositories;
}

export async function registerHotelAvailabilityRoutes(
  app: AppFastify,
  deps: HotelAvailabilityRouteDeps,
): Promise<void> {
  app.get(
    '/hotels/availability',
    { schema: { querystring: publicApi.hotelAvailabilityQuerySchema } },
    async (request, reply) => {
      const query = request.query as {
        checkIn: string;
        checkOut: string;
        roomCount: number;
        guestCount: number;
        parkingTag?: string;
        priceMaxFen?: number;
        hasBreakfast?: boolean;
        roomTypeCode?: string;
        merchantId?: string;
        query?: string;
        longitude?: number;
        latitude?: number;
        locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
      };
      const hasBreakfastTag = (tags: string[]): boolean =>
        tags.some((t) => /早餐|含早|breakfast/i.test(t));
      const nights = enumerateNights(query.checkIn, query.checkOut);
      const firstNight = nights[0] ?? query.checkIn;
      const lastNight = nights[nights.length - 1] ?? query.checkIn;

      // 之前固定 pageSize:50 —— 活跃酒店超过 50 家时，排在后面的酒店（哪怕有房型与库存）
      // 永远查不到：实测库里有 111 家，新灌房型的 20 家排名 92–111，接口直接返回 0 条。
      // 改为分页取全量，并用 MAX_HOTELS 兜底避免异常数据导致无界查询。
      const MAX_HOTELS = 300;
      type MerchantCard = Awaited<ReturnType<typeof deps.merchant.queryService.list>>['items'][number];
      const collected: MerchantCard[] = [];
      let cursor: string | null = null;

      // 详情页按日期查实时价：直接锁定单家酒店，跳过全量分页（111 家酒店时省掉上百次查询）。
      if (query.merchantId !== undefined) {
        const detail = await deps.merchant.queryService.getDetail({
          merchantId: query.merchantId,
          locale: query.locale,
        });
        collected.push(detail.merchant);
      } else do {
        const page = await deps.merchant.queryService.list({
          category: 'hotel',
          locale: query.locale,
          // 酒店名称关键词：复用商家检索的字面包含匹配（display_name + 三语译文）。
          ...(query.query ? { query: query.query } : {}),
          ...(query.parkingTag ? { parkingTag: query.parkingTag } : {}),
          ...(query.longitude !== undefined && query.latitude !== undefined
            ? { longitude: query.longitude, latitude: query.latitude }
            : {}),
          pageSize: 100,
          ...(cursor ? { cursor } : {}),
        });
        collected.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor && collected.length < MAX_HOTELS);

      const items: Array<Record<string, unknown>> = [];
      for (const card of collected) {
        const roomTypes = await deps.stay.roomTypes.list({ merchantId: card.merchantId, status: 'active' });
        for (const roomType of roomTypes) {
          if (query.roomTypeCode && roomType.code !== query.roomTypeCode) continue;
          if (roomType.capacity < query.guestCount) continue;
          let inventory;
          try {
            inventory = await deps.stay.inventory.listRange({
              merchantId: card.merchantId,
              roomTypeId: roomType.id,
              from: firstNight,
              to: lastNight,
            });
          } catch {
            continue;
          }
          const byDate = new Map(inventory.map((row) => [row.inventoryDate, row]));
          let availableRooms = Number.POSITIVE_INFINITY;
          let nightlyPriceFen = roomType.basePriceFen;
          for (const night of nights) {
            const row = byDate.get(night);
            if (!row) {
              availableRooms = 0;
              break;
            }
            availableRooms = Math.min(availableRooms, row.availableRooms);
            if (row.priceFen > 0) nightlyPriceFen = row.priceFen;
          }
          if (!Number.isFinite(availableRooms) || availableRooms < query.roomCount) continue;
          if (query.priceMaxFen !== undefined && nightlyPriceFen > query.priceMaxFen) continue;
          const breakfast = hasBreakfastTag(card.featureTags);
          if (query.hasBreakfast === true && !breakfast) continue;
          const translation =
            roomType.translations.find((entry) => entry.locale === query.locale) ??
            roomType.translations.find((entry) => entry.locale === 'zh-CN') ??
            roomType.translations[0];
          items.push({
            merchantId: card.merchantId,
            merchantName: card.displayName,
            roomTypeId: roomType.id,
            roomTypeName: translation?.name ?? roomType.nameZh,
            nightlyPriceFen,
            roomAmountFen: nightlyPriceFen * nights.length * query.roomCount,
            depositFen: roomType.depositFen,
            availableRooms,
            capacity: roomType.capacity,
            bedType: roomType.bedType,
            bedCount: roomType.bedCount,
            distanceMeters: card.distanceMeters,
            // ── 重构 v2 §5.2：距离语义 / 房态标签 / 早餐 / 价格快照 ──────────────
            distanceBasis: card.distanceBasis ?? (card.distanceMeters !== null ? 'user' : 'unknown'),
            availabilityLabel: availableRooms <= 2 ? '仅剩 ' + availableRooms + ' 间' : '可订 ' + availableRooms + ' 间',
            hasBreakfast: breakfast,
            priceSnapshotAsOf: new Date().toISOString(),
            supportsKazakh: card.supportsKazakh,
            supportsRussian: card.supportsRussian,
            parkingTags: card.parkingTags,
            // §7.3 地图位置：只投影商家记录中已确认口径（GCJ-02）的有效经纬度。
            location: publicApi.resolveMerchantLocation({
              latitude: card.latitude,
              longitude: card.longitude,
              addressText: card.addressText,
            }),
          });
        }
      }

      items.sort((left, right) => {
        const priceDiff = Number(left.nightlyPriceFen) - Number(right.nightlyPriceFen);
        if (priceDiff !== 0) return priceDiff;
        return String(left.roomTypeId).localeCompare(String(right.roomTypeId));
      });

      return reply.send(
        envelope(request, {
          items: items.slice(0, 120),
          inventoryAsOf: new Date().toISOString(),
        }),
      );
    },
  );

  /**
   * 酒店可售方案（ARCH_SPEC-hotel-booking-v2 §5.1）。
   * 只读：不占库存、不锁行；价格按逐晚聚合并乘房间数，方案调整价参与逐晚价。
   */
  /**
   * 酒店独立详情投影（ARCH_SPEC-detail-pages-v1 §3.2）。
   * 只读；非住宿类目返回 KTT_1003；报价仍走 /hotels/{id}/offers。
   * 图集只投影已授权图片，不允许未授权素材上 C 端。
   */
  app.get(
    '/hotels/:id',
    {
      schema: {
        params: z.object({ id: z.string().uuid() }),
        querystring: z.object({ locale: publicApi.merchantListQuerySchema.shape.locale }),
      },
    },
    async (request, reply) => {
      const params = request.params as { id: string };
      const query = request.query as { locale: 'zh-CN' | 'ru-RU' | 'kk-KZ' };
      const detail = await deps.merchant.queryService.getDetail({
        merchantId: params.id,
        locale: query.locale,
      });
      const card = detail.merchant as unknown as Record<string, unknown>;
      if (card.category !== 'hotel') {
        throw new KttError('KTT_1003', '该商家不是住宿类目');
      }

      const [profileRow, full, roomTypes, summary, merchantRecord] = await Promise.all([
        deps.repositories.hotelProfiles.get(params.id),
        deps.repositories.merchants.findFullById(params.id),
        deps.stay.roomTypes.list({ merchantId: params.id, status: 'active' }),
        deps.repositories.hotelOrderReviews.summary(params.id),
        // 对外电话走已映射的记录（findFullById 返回原始列名，取驼峰会拿不到）。
        deps.repositories.merchants.findById(params.id),
      ]);

      const mediaRows = Array.isArray(full?.media) ? (full.media as Array<Record<string, unknown>>) : [];
      const gallery = mediaRows
        .filter((item) => item.authorization_status === 'authorized')
        .filter((item) => item.kind === 'cover' || item.kind === 'gallery')
        .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
        .map((item) => ({
          url: String(item.url ?? ''),
          sceneType: String(item.scene_type ?? 'gallery'),
          authorizationStatus: 'authorized' as const,
          caption: null as string | null,
        }))
        .filter((item) => item.url.length > 0)
        .slice(0, 20);

      const facilities = Array.isArray(full?.facilities) ? ((full?.facilities as string[]) ?? []) : [];
      const translation =
        profileRow?.translations.find((entry) => entry.locale === query.locale) ??
        profileRow?.translations.find((entry) => entry.locale === 'zh-CN') ??
        null;

      const depositFen =
        roomTypes.length > 0 ? Math.max(...roomTypes.map((room) => room.depositFen ?? 0)) : null;
      // 前台在线：15 分钟内有过鉴权请求的前台账号（心跳由 plugins/auth 写入）。
      const frontdeskLive = await deps.repositories.staffUsers.hasRecentlyActiveStaff(
        params.id,
        new Date(Date.now() - 15 * 60_000),
      );

      const todayIso = kttCalendarDate(new Date()).iso;
      const tonightRows = (
        await Promise.all(
          roomTypes.map((room) => deps.repositories.inventory.listRange(room.id, todayIso, todayIso)),
        )
      ).flat();
      const availableTonight =
        tonightRows.length === 0 ? null : tonightRows.some((row) => row.availableRooms > 0);

      // 床位价口径：有三床房时取三床房价 ÷ 3；没有三床房时取标准间价 ÷ 2。
      // 两者都没有时退回最低房价，避免关键指标出现空白。
      const pricedRooms = roomTypes.filter((room) => room.basePriceFen >= 0);
      const threeBedRoom = pricedRooms.find((room) => room.nameZh.includes('三床'));
      const standardRoom = pricedRooms.find((room) => room.nameZh.includes('标准间'));
      const bedPriceFen = threeBedRoom
        ? Math.round(threeBedRoom.basePriceFen / 3)
        : standardRoom
          ? Math.round(standardRoom.basePriceFen / 2)
          : pricedRooms.length > 0
            ? Math.min(...pricedRooms.map((room) => room.basePriceFen))
            : null;

      const profile = {
        originalName: String(card.displayName ?? ''),
        translatedName: null,
        translationStatus: 'fallback_zh' as const,
        hardConditions: {
          parkingVehicleClass: profileRow?.parkingVehicleClass ?? 'unknown',
          russianFrontdeskState: profileRow?.russianFrontdeskState ?? 'unknown',
          hotWaterState: profileRow?.hotWaterState ?? 'unknown',
          // 登记材料：来自 hotel_profiles.registration_material_state（此前硬编码 unknown）。
          registrationMaterialState: profileRow?.registrationMaterialState ?? 'unknown',
        },
        metrics: {
          bedPriceFen,
          driveMinutesFromOrigin: profileRow?.originDriveMinutes ?? null,
          frontdeskLive,
          // 今晚有位：按「今天」的房态聚合；没有任何房态记录时保持未知（null），
          // 有记录则只要有可售房即为 true。
          availableTonight,
        },
        stayPolicy: {
          checkInTime: profileRow?.checkInTime ?? null,
          checkOutTime: profileRow?.checkOutTime ?? null,
          depositFen,
          depositRefundMode: 'original_route' as const,
          paymentMode:
            card.acceptsAlipay === true ? ('online_alipay' as const) : ('pay_at_store' as const),
          depositNote: translation?.depositNote ?? null,
        },
        roomTypes: roomTypes.map((room) => ({
          roomTypeId: room.id,
          name:
            room.translations.find((entry) => entry.locale === query.locale)?.name ?? room.nameZh,
          roomClass: 'unknown' as const,
          priceFen: room.basePriceFen,
          unit: 'per_room' as const,
          includes: [] as string[],
          remaining: null,
        })),
        gallery,
        parkingNote: translation?.parkingNote ?? null,
        facilities,
        reviewsSummary: {
          average: summary.ratingAvg,
          sampleCount: summary.reviewCount,
          sourceLabel: 'driver_verified',
        },
      };

      return reply.send(
        envelope(request, {
          merchantId: params.id,
          displayName: String(card.displayName ?? ''),
          addressText: card.addressText === null || card.addressText === undefined ? null : String(card.addressText),
          // 详情页 §10 底部固定栏需要拨号：对外电话（非下单联系人密文）。
          // §10 底部固定栏拨号：对外电话（非下单联系人密文）。
          // 注意 findFullById 返回的是 { merchant: {...} } 嵌套结构，不是扁平行。
          contactPhonePublic:
            (full as { merchant?: { contactPhonePublic?: string | null } } | null)?.merchant
              ?.contactPhonePublic ??
            (merchantRecord as unknown as { contactPhonePublic?: string | null } | null)
              ?.contactPhonePublic ??
            null,
          latitude: typeof card.latitude === 'number' ? card.latitude : null,
          longitude: typeof card.longitude === 'number' ? card.longitude : null,
          profile,
        }),
      );
    },
  );

  /**
   * GET /hotels/:id/reviews —— 入住评价分页（ARCH_SPEC-detail-pages-v1 §3.2）。
   * 只返回 published；原文与译文分离，当前无译文时标 original，不冒充 AI 译。
   */
  app.get(
    '/hotels/:id/reviews',
    {
      schema: {
        params: z.object({ id: z.string().uuid() }),
        querystring: publicApi.detailReviewQuerySchema,
      },
    },
    async (request, reply) => {
      const params = request.params as { id: string };
      const query = request.query as z.infer<typeof publicApi.detailReviewQuerySchema>;
      const rows = await deps.repositories.hotelOrderReviews.listByMerchant({
        merchantId: params.id,
        limit: query.limit,
      });
      const items = rows.map((row) => {
        const ratings = row.ratings as Record<string, unknown>;
        const overall =
          typeof ratings.overall === 'number'
            ? ratings.overall
            : (() => {
                const values = Object.values(ratings).filter((value): value is number => typeof value === 'number');
                return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 5;
              })();
        return {
          reviewId: row.id,
          authorMasked: '司机',
          score: Math.max(1, Math.min(5, Math.round(overall))),
          tags: row.tags.slice(0, 12),
          originalText: (row.text ?? '').slice(0, 2000),
          originalLocale: 'zh-CN' as const,
          displayText: (row.text ?? '').slice(0, 2000),
          translationStatus: 'original' as const,
          // 只有已完成订单能评价，因此恒为已验证入住。
          verified: true,
          createdAt: (row.createdAt ?? new Date()).toISOString(),
        };
      });
      return reply.send(envelope(request, { items, nextCursor: null }));
    },
  );

  app.get(
    '/hotels/:id/offers',
    {
      schema: {
        params: z.object({ id: z.string().uuid() }),
        querystring: publicApi.hotelOffersQuerySchema,
      },
    },
    async (request, reply) => {
      const params = request.params as { id: string };
      const query = request.query as {
        checkIn: string;
        checkOut: string;
        roomCount: number;
        guestCount: number;
        roomTypeId?: string;
        locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
      };
      const offers = await deps.stay.offers.listOffers({
        merchantId: params.id,
        checkIn: query.checkIn,
        checkOut: query.checkOut,
        roomCount: query.roomCount,
        guestCount: query.guestCount,
        locale: query.locale,
        ...(query.roomTypeId ? { roomTypeId: query.roomTypeId } : {}),
      });
      // 报价快照：页面价不是锁价，15 分钟后失效，过期由 KTT_2101 表达。
      const quoteGeneratedAt = new Date();
      const quoteExpiresAt = new Date(quoteGeneratedAt.getTime() + 15 * 60_000);
      const depositByRoomType = new Map(
        (await deps.stay.roomTypes.list({ merchantId: params.id, status: 'active' })).map((room) => [
          room.id,
          room.depositFen,
        ]),
      );
      const items = offers.map((item) => ({
        ...item,
        quoteGeneratedAt: quoteGeneratedAt.toISOString(),
        quoteExpiresAt: quoteExpiresAt.toISOString(),
        depositFen: depositByRoomType.get(item.roomTypeId) ?? 0,
        depositRefundMode: 'original_route' as const,
        payableAtHotelFen: item.paymentMode === 'pay_at_hotel' ? item.totalFen : 0,
        settlementNote: null,
      }));
      return reply.send(
        envelope(request, {
          merchantId: params.id,
          items,
          pricedAt: quoteGeneratedAt.toISOString(),
        }),
      );
    },
  );
}
