/**
 * @ktt/api / routes / advice —— 建议个性化统一接口（POST /advice:personalize）。
 *
 * 只读：按目标类型载入详情读模型 → 规则层生成事实包 → 编排器（模型受开关约束）。
 * 客户端不得上传价格/库存/政策；事实全部来自服务端。
 */
import { z } from 'zod';
import { KttError } from '@ktt/contracts';
import type { Repositories } from '@ktt/db';
import type { AppFastify } from '../bootstrap/types.ts';
import { requireVisitor } from '../plugins/auth.ts';
import { envelope } from '../plugins/errors.ts';
import {
  buildHotelFactPack,
  buildMerchantFactPack,
  buildProductFactPack,
} from '../services/advice/facts.ts';
import type { AdviceFactPack, AdviceLocale, AdvicePersonalizeResult } from '../services/advice/types.ts';

export interface AdviceRouteDeps {
  repositories: Repositories;
  stay: {
    roomTypes: {
      list(input: { merchantId: string; status: 'active' }): Promise<
        Array<{ id: string; nameZh: string; capacity: number; basePriceFen: number; depositFen: number }>
      >;
    };
  };
  personalize: (
    visitorId: string,
    targetType: 'hotel' | 'merchant' | 'product',
  ) => (pack: AdviceFactPack) => Promise<AdvicePersonalizeResult>;
}

const bodySchema = z.object({
  target: z.object({
    type: z.enum(['hotel', 'merchant', 'product']),
    id: z.string().uuid(),
  }),
  locale: z.enum(['zh-CN', 'ru-RU', 'kk-KZ']),
  context: z
    .object({
      headcount: z.number().int().min(1).max(20).optional(),
      guestCount: z.number().int().min(1).max(20).optional(),
      roomCount: z.number().int().min(1).max(10).optional(),
      budgetFen: z.number().int().min(0).max(10_000_000).optional(),
      checkIn: z.string().optional(),
      checkOut: z.string().optional(),
      preferenceTags: z.array(z.string().max(24)).max(8).optional(),
    })
    .optional(),
});

export async function registerAdviceRoutes(app: AppFastify, deps: AdviceRouteDeps): Promise<void> {
  app.post('/advice:personalize', { schema: { body: bodySchema } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const body = request.body as z.infer<typeof bodySchema>;
    const locale = body.locale as AdviceLocale;
    const audience = {
      ...(body.context ?? {}),
      preferenceTags: body.context?.preferenceTags ?? [],
    };

    /**
     * 商家名称/房源名/服务名按请求语言取译文，避免俄语/哈语建议卡出现中文。
     */
    const localizedMerchantTitle = async (merchantId: string, fallback: string): Promise<string> => {
      const translations = await deps.repositories.merchants.listTranslationsFor([merchantId]);
      const list = translations.get(merchantId) ?? [];
      const picked = list.find((item) => item.locale === locale) ?? list.find((item) => item.locale === 'zh-CN');
      return picked?.displayName ?? fallback;
    };

    let pack: AdviceFactPack;
    try {
      if (body.target.type === 'merchant') {
        const merchant = await deps.repositories.merchants.findById(body.target.id);
        if (!merchant) throw new KttError('KTT_1003', '商家不存在');
        const offerings = await deps.repositories.offerings.listByMerchant(body.target.id, { status: 'active' });
        pack = buildMerchantFactPack({
          merchantId: body.target.id,
          title: await localizedMerchantTitle(body.target.id, merchant.displayName),
          locale,
          audience,
          offerings: offerings.map((item) => ({
            offeringId: item.id,
            name:
              item.translations.find((entry) => entry.locale === locale)?.name ??
              item.translations.find((entry) => entry.locale === 'zh-CN')?.name ??
              item.nameZh,
            priceFen: item.priceFen,
          })),
          // 商户档案没有人均/营业态字段，这两项交由规则层按菜单与投影缺失处理。
          pricePerPersonFen: null,
          openState: 'unknown',
        });
      } else if (body.target.type === 'product') {
        const detail = await deps.repositories.productDetails.getDetail(body.target.id);
        if (!detail) throw new KttError('KTT_1003', '商品不存在');
        const profile = detail.profile;
        if (!profile) throw new KttError('KTT_2101', '该商品暂无有效报价');
        const translation = detail.translations.find((item) => item.locale === locale) ?? detail.translations.find((item) => item.locale === 'zh-CN');
        const goodsFen = detail.minPriceFen ?? 0;
        pack = buildProductFactPack({
          productId: detail.productId,
          title: detail.titleZh,
          locale,
          audience,
          quote: {
            goodsFen,
            freightFen: profile.freightFen,
            serviceFeeFen: profile.serviceFeeFen,
            totalFen: goodsFen + profile.freightFen + profile.serviceFeeFen,
            expiresAt: profile.quoteExpiresAt.toISOString(),
          },
          delivery: { daysMin: profile.deliveryDaysMin, daysMax: profile.deliveryDaysMax },
          skus: detail.skus.map((sku) => ({
            skuId: sku.skuId,
            label: sku.labels.find((label) => label.locale === locale)?.label ?? sku.sourceSkuRef,
            priceFen: sku.priceFen,
          })),
          staticReason: translation?.recommendationReason ?? null,
        });
      } else {
        const merchant = await deps.repositories.merchants.findById(body.target.id);
        if (!merchant) throw new KttError('KTT_1003', '商家不存在');
        const profile = await deps.repositories.hotelProfiles.get(body.target.id);
        const rooms = await deps.stay.roomTypes.list({ merchantId: body.target.id, status: 'active' });
        pack = buildHotelFactPack({
          merchantId: body.target.id,
          title: await localizedMerchantTitle(body.target.id, merchant.displayName),
          locale,
          audience,
          roomTypes: rooms.map((room) => ({
            roomTypeId: room.id,
            name: room.nameZh,
            priceFen: room.basePriceFen,
            capacity: room.capacity,
          })),
          checkInTime: profile?.checkInTime ?? null,
          checkOutTime: profile?.checkOutTime ?? null,
          depositFen: rooms.length > 0 ? Math.max(...rooms.map((room) => room.depositFen ?? 0)) : null,
        });
      }
    } catch (error) {
      if (error instanceof KttError) throw error;
      throw new KttError('KTT_1000', '建议生成失败');
    }

    const result = await deps.personalize(visitorId, pack.target.type)(pack);
    return reply.send(envelope(request, result));
  });
}
