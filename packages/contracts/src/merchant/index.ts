/**
 * @ktt/contracts / merchant —— 商家后台接口（ARCH_SPEC §7.4）
 * 员工身份为 Bearer Access Token + Refresh Cookie；所有查询强制 merchant scope。
 */
import { z } from 'zod';
import {
  cursorPageSchema,
  fenSchema,
  idempotencyKeySchema,
  isoDateSchema,
  isoDateTimeSchema,
  localeSchema,
  uuidSchema,
} from '../common/index.ts';
import {
  dispatchTaskSchema,
  hotelOrderSchema,
  merchantCardSchema,
  merchantCategorySchema,
  offeringSchema,
  priceBandSchema,
  shoppingOrderSchema,
} from '../public/index.ts';

export const staffRoleSchema = z.enum(['merchant_staff', 'merchant_admin', 'operator', 'super_admin']);
export const recordStatusSchema = z.enum(['draft', 'pending_review', 'active', 'suspended', 'archived']);

export const staffLoginInputSchema = z.object({
  username: z.string().min(3).max(64),
  password: z.string().min(8).max(256),
  totpCode: z.string().regex(/^\d{6}$/).optional(),
});
export const staffLoginDataSchema = z.object({
  accessToken: z.string().min(1),
  expiresIn: z.number().int().min(60),
  user: z.object({
    staffUserId: uuidSchema,
    username: z.string().min(1),
    displayName: z.string().min(1),
    role: staffRoleSchema,
    merchantId: uuidSchema.nullable(),
  }),
});
export const staffRefreshDataSchema = z.object({
  accessToken: z.string().min(1),
  expiresIn: z.number().int().min(60),
});
export const staffLogoutDataSchema = z.object({ loggedOut: z.literal(true) });

export const merchantTranslationSchema = z.object({
  locale: localeSchema,
  displayName: z.string().min(1),
  summary: z.string(),
  addressText: z.string().min(1),
  notices: z.string().nullable(),
});
export const merchantSubscriptionSchema = z.object({
  planCode: z.enum(['basic_99', 'priority_199', 'premium_299']),
  startsAt: isoDateTimeSchema,
  endsAt: isoDateTimeSchema,
  status: z.enum(['pending', 'active', 'expired', 'cancelled']),
});
export const merchantProfileDataSchema = z.object({
  merchant: merchantCardSchema.extend({
    legalName: z.string().min(1),
    verificationStatus: recordStatusSchema,
    status: recordStatusSchema,
    contactPhoneMasked: z.string().nullable(),
    version: z.number().int(),
  }),
  translations: z.array(merchantTranslationSchema),
  subscription: merchantSubscriptionSchema.nullable(),
});

export const merchantProfilePatchInputSchema = z.object({
  contactPhone: z.string().max(32).optional(),
  businessHours: z.record(z.string(), z.unknown()).optional(),
  featureTags: z.array(z.string().max(32)).max(30).optional(),
  parkingTags: z.array(z.string().max(32)).max(20).optional(),
  halal: z.boolean().optional(),
  supportsKazakh: z.boolean().optional(),
  supportsRussian: z.boolean().optional(),
  priceBand: priceBandSchema.nullable().optional(),
  translations: z.array(merchantTranslationSchema.omit({ locale: true }).extend({ locale: localeSchema })).optional(),
  version: z.number().int().min(1),
});
export const merchantProfilePatchDataSchema = z.object({ merchant: merchantProfileDataSchema.shape.merchant });

export const offeringWriteInputSchema = z.object({
  type: z.enum(['menu_item', 'leisure_service', 'hotel_service']),
  nameZh: z.string().min(1).max(200),
  priceFen: fenSchema.nullable().optional(),
  attributes: z.record(z.string(), z.unknown()).default({}),
  translations: z.array(
    z.object({
      locale: localeSchema,
      name: z.string().min(1).max(200),
      description: z.string().max(2000).nullable().optional(),
    }),
  ),
  status: recordStatusSchema.default('active'),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  /** C1：所属菜单/服务分类；null 表示未分类。必须是本商家的分类。 */
  menuCategoryId: uuidSchema.nullable().optional(),
  version: z.number().int().min(1).optional(),
});
export const offeringWriteDataSchema = z.object({ offering: offeringSchema });

/** C1：商家菜单/服务分类（餐饮/休闲/住宿通用）。 */
export const menuCategoryWriteInputSchema = z.object({
  nameZh: z.string().trim().min(1).max(40),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});
export const menuCategoryPatchInputSchema = z.object({
  nameZh: z.string().trim().min(1).max(40).optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  status: recordStatusSchema.optional(),
});

export const inventoryUpdateInputSchema = z.object({
  roomTypeId: uuidSchema,
  dates: z
    .array(
      z.object({
        date: isoDateSchema,
        totalRooms: z.number().int().min(0).max(9999),
        availableRooms: z.number().int().min(0).max(9999),
        priceFen: fenSchema,
        version: z.number().int().min(1).optional(),
      }),
    )
    .min(1)
    .max(31),
});
export const inventoryUpdateDataSchema = z.object({
  updated: z.array(
    z.object({
      date: isoDateSchema,
      totalRooms: z.number().int(),
      availableRooms: z.number().int(),
      heldRooms: z.number().int(),
      priceFen: fenSchema,
      version: z.number().int(),
    }),
  ),
});

export const merchantHotelOrdersQuerySchema = z.object({
  status: z.string().min(1).optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  cursor: z.string().min(1).optional(),
});
export const merchantHotelOrdersDataSchema = cursorPageSchema(hotelOrderSchema);

export const merchantOrderDecisionInputSchema = z.object({
  accepted: z.boolean(),
  reason: z.string().max(500).optional(),
});
export const merchantOrderDecisionDataSchema = z.object({ order: hotelOrderSchema });

export const merchantCheckInInputSchema = z.object({ checkedInAt: isoDateTimeSchema });
export const merchantCheckInDataSchema = z.object({ order: hotelOrderSchema });

/** 离店登记（P0-11）：押金只登记线下处理结果枚举，不落支付凭据。 */
export const merchantCheckOutInputSchema = z.object({
  checkedOutAt: isoDateTimeSchema.optional(),
  depositDisposition: z.enum(['none', 'refunded_offline', 'charged_offline']),
  note: z.string().max(200).optional(),
});
export const merchantCheckOutDataSchema = z.object({ order: hotelOrderSchema });

export const merchantDispatchQuerySchema = z.object({
  status: z.string().min(1).optional(),
  cursor: z.string().min(1).optional(),
});
export const merchantDispatchDataSchema = cursorPageSchema(dispatchTaskSchema);

export const dispatchDecisionInputSchema = z.object({
  accepted: z.boolean(),
  reason: z.string().max(500).optional(),
});
export const dispatchDecisionDataSchema = z.object({
  task: dispatchTaskSchema,
  shoppingOrder: shoppingOrderSchema,
});

export const merchantShoppingOrderStatusInputSchema = z.object({
  status: z.enum([
    'merchant_ordering',
    'shipped_to_merchant',
    'received_by_merchant',
    'ready_for_pickup',
    'delivered',
  ]),
  externalPurchaseNo: z.string().max(128).optional(),
  note: z.string().max(500).optional(),
  version: z.number().int().min(1),
});
export const merchantShoppingOrderStatusDataSchema = z.object({ order: shoppingOrderSchema });

export const merchantDashboardQuerySchema = z.object({
  from: isoDateSchema,
  to: isoDateSchema,
});
export const merchantDashboardDataSchema = z.object({
  views: z.number().int().min(0),
  leads: z.number().int().min(0),
  effectiveLeads: z.number().int().min(0),
  orders: z.number().int().min(0),
  conversionRate: z.number().min(0).max(1),
  dataDelayedMinutes: z.number().int().min(0).max(15),
});

/** 商家自建 offering / 库存等写接口统一要求的幂等键（HTTP 头）。 */
export const merchantWriteHeadersSchema = z.object({ idempotencyKey: idempotencyKeySchema });

export const merchantOfferingCreatePathSchema = z.object({}).strict();
export const merchantOfferingUpdatePathSchema = z.object({ id: uuidSchema });
export const merchantHotelOrderPathSchema = z.object({ id: uuidSchema });
export const merchantDispatchPathSchema = z.object({ id: uuidSchema });
export const merchantShoppingOrderPathSchema = z.object({ id: uuidSchema });

export const merchantCategoryFilterSchema = z.object({
  category: merchantCategorySchema.optional(),
  cursor: z.string().min(1).optional(),
});
