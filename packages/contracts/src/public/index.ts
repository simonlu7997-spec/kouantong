/**
 * @ktt/contracts / public —— C 端与公共接口（ARCH_SPEC §7.3）
 * 每个 Schema 对应契约表中的一行；错误码与幂等策略在同一目录的 ../registry.ts 汇总。
 */
import { z } from 'zod';
import {
  appTargetSchema,
  channelSchema,
  cursorPageSchema,
  fenSchema,
  idempotencyKeySchema,
  isoDateSchema,
  isoDateTimeSchema,
  localeSchema,
  rateSchema,
  uuidSchema,
} from '../common/index.ts';
import { handoffSchema, needSchema } from '../need/index.ts';
import { detailMediaItemSchema, merchantDetailProfileSchema } from './detail.ts';

/** 三类详情页契约（ARCH_SPEC-detail-pages-v1 §3）。 */
export * from './detail.ts';

export const merchantCategorySchema = z.enum([
  'hotel',
  'restaurant',
  'leisure',
  'shopping_fulfiller',
]);
export const priceBandSchema = z.enum(['budget', 'mid', 'premium']);

/**
 * 商家地理位置（ARCH_SPEC §7.3「地图位置响应契约」/ Task 31）。
 *
 * 口径：merchants.longitude/latitude 按照 GCJ-02 解释（§7.3），**不做任何静默转换或重新标注**；
 * 仅当一组经纬度同时有效（经度 -180..180、纬度 -90..90，且非 (0,0) 占位）时填充，否则为 null。
 * 只投影既有商家数据，不调用高德地理编码，不新增端点或数据库字段。
 */
export const merchantLocationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  addressText: z.string().min(1).nullable(),
});

/** 地图/导航可见位置（坐标按 GCJ-02 解释）。 */
export interface MerchantLocation {
  latitude: number;
  longitude: number;
  addressText: string | null;
}

/** 位置有效性判定的唯一口径（API 投影与 H5 共用同一规则，避免漂移）。 */
export function resolveMerchantLocation(input: {
  latitude?: number | null;
  longitude?: number | null;
  addressText?: string | null;
}): MerchantLocation | null {
  const latitude = input.latitude;
  const longitude = input.longitude;
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90) return null;
  if (longitude < -180 || longitude > 180) return null;
  if (latitude === 0 && longitude === 0) return null;
  const addressText =
    typeof input.addressText === 'string' && input.addressText.trim().length > 0 ? input.addressText : null;
  return { latitude, longitude, addressText };
}

/** 商家卡片（GET /merchants 列表项）。 */
export const merchantCardSchema = z.object({
  merchantId: uuidSchema,
  category: merchantCategorySchema,
  displayName: z.string().min(1),
  summary: z.string().default(''),
  addressText: z.string().min(1),
  longitude: z.number().nullable(),
  latitude: z.number().nullable(),
  priceBand: priceBandSchema.nullable(),
  supportsKazakh: z.boolean(),
  supportsRussian: z.boolean(),
  halal: z.boolean(),
  parkingTags: z.array(z.string()),
  featureTags: z.array(z.string()),
  openNow: z.boolean().nullable(),
  distanceMeters: z.number().int().min(0).nullable().default(null),
  subscriptionPlan: z.string().nullable().default(null),
  // ── 重构 v2 §5.2：商家卡片展示增强 ──────────────────────────────
  categoryCode: z.string().nullable().optional(),
  coverUrl: z.string().nullable().optional(),
  ratingAvg: z.number().min(0).max(5).nullable().optional(),
  reviewCount: z.number().int().min(0).optional(),
  avgPriceFen: fenSchema.nullable().optional(),
  distanceBasis: z.enum(['user', 'port', 'unknown']).optional(),
  primaryAction: z
    .object({ kind: z.enum(['book', 'search', 'call', 'navigate', 'detail']), label: z.string().min(1) })
    .optional(),
});

export const offeringSchema = z.object({
  offeringId: uuidSchema,
  offeringType: z.enum(['menu_item', 'leisure_service', 'hotel_service']),
  name: z.string().min(1),
  description: z.string().nullable(),
  priceFen: fenSchema.nullable(),
  attributes: z.record(z.string(), z.unknown()),
  status: z.string(),
  sortOrder: z.number().int(),
  /** 菜单分类（餐饮/休闲）；未分类为 null。 */
  categoryId: uuidSchema.nullable().optional(),
});

export const hotelRoomTypeSchema = z.object({
  roomTypeId: uuidSchema,
  code: z.string().min(1),
  name: z.string().min(1),
  capacity: z.number().int().min(1).max(20),
  bedType: z.string().nullable(),
  /** Phase 2：床位数；null = 未录入（不得由前端或服务端推断）。 */
  bedCount: z.number().int().min(1).max(8).nullable(),
  basePriceFen: fenSchema,
  depositFen: fenSchema,
});

/** GET /merchants/:id 的 data。 */
/** 商家营业时间（0=周日 … 6=周六）。 */
export const merchantBusinessHourSchema = z.object({
  weekday: z.number().int().min(0).max(6),
  isClosed: z.boolean(),
  openTime: z.string().nullable(),
  closeTime: z.string().nullable(),
});

/** 特殊营业日（近 7 天窗口）。 */
export const merchantSpecialHourSchema = z.object({
  date: isoDateSchema,
  isClosed: z.boolean(),
  openTime: z.string().nullable(),
  closeTime: z.string().nullable(),
  note: z.string().nullable(),
});

export const merchantMenuCategorySchema = z.object({
  categoryId: uuidSchema,
  name: z.string().min(1),
  sortOrder: z.number().int(),
});

export const merchantDetailSchema = z.object({
  merchant: merchantCardSchema.extend({ legalName: z.string().min(1) }),
  offerings: z.array(offeringSchema),
  hotelRoomTypes: z.array(hotelRoomTypeSchema).optional(),
  // ── 餐饮/休闲详情（V1）：全部 optional，旧客户端不受影响 ──────────────
  businessHours: z.array(merchantBusinessHourSchema).max(7).optional(),
  specialHours: z.array(merchantSpecialHourSchema).max(31).optional(),
  menuCategories: z.array(merchantMenuCategorySchema).max(50).optional(),
  /** 对外营业电话；未公开时为 undefined。 */
  contactPhonePublic: z.string().max(32).optional(),
  /** 详情页专用投影（ARCH_SPEC-detail-pages-v1 §2.2）；无档案时为 undefined。 */
  detailProfile: merchantDetailProfileSchema.optional(),
  /** 场景化图集（门脸/店内/菜品/路口），未配置时回退 images。 */
  gallery: z.array(detailMediaItemSchema).max(20).optional(),
});

export const merchantListResponseSchema = z.object({
  items: z.array(merchantCardSchema),
  nextCursor: z.string().nullable(),
});

export const merchantListQuerySchema = z.object({
  category: merchantCategorySchema,
  locale: localeSchema,
  /**
   * §4.4：可选商户名称/关键词（向后兼容新增）。服务端按 Unicode 首尾裁剪后做大小写不敏感
   * 字面包含匹配，缺省即保持既有全品类浏览行为。
   */
  query: z.string().min(1).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
  latitude: z.coerce.number().min(-90).max(90).optional(),
  priceBand: priceBandSchema.optional(),
  halal: z.coerce.boolean().optional(),
  parkingTag: z.string().min(1).optional(),
  openNow: z.coerce.boolean().optional(),
  // ── 重构 v2 §5.2：列表筛选增强 ──────────────────────────────
  categoryCode: z.string().min(1).max(64).optional(),
  kind: z.string().min(1).max(32).optional(),
  cuisine: z.string().min(1).max(32).optional(),
  language: z.enum(['zh-CN', 'ru-RU', 'kk-KZ']).optional(),
  distanceMaxM: z.coerce.number().int().min(0).optional(),
  facilityCodes: z.array(z.string().min(1).max(64)).max(20).optional(),
  cursor: z.string().min(1).optional(),
});

/** 住宿候选（GET /hotels/availability）：最多 120 条，且不锁库存。 */
export const hotelChoiceSchema = z.object({
  merchantId: uuidSchema,
  merchantName: z.string().min(1),
  roomTypeId: uuidSchema,
  roomTypeName: z.string().min(1),
  nightlyPriceFen: fenSchema,
  roomAmountFen: fenSchema,
  depositFen: fenSchema,
  availableRooms: z.number().int().min(0),
  capacity: z.number().int().min(1),
  bedType: z.string().nullable(),
  /** Phase 2：床位数；null/缺省 = 未录入。 */
  bedCount: z.number().int().min(1).max(8).nullable().optional(),
  distanceMeters: z.number().int().min(0).nullable(),
  supportsKazakh: z.boolean(),
  supportsRussian: z.boolean(),
  parkingTags: z.array(z.string()),
  /** §7.3：同一商家的多个房型共享同一位置（H5 按 merchantId 只绘制一个 marker）。 */
  location: merchantLocationSchema.nullable().default(null),
  // ── 重构 v2 §5.2：住宿候选展示增强 ──────────────────────────────
  coverUrl: z.string().nullable().optional(),
  nameZh: z.string().optional(),
  nameRu: z.string().nullable().optional(),
  nameKk: z.string().nullable().optional(),
  distanceBasis: z.enum(['user', 'port', 'unknown']).optional(),
  availabilityLabel: z.string().optional(),
  hasBreakfast: z.boolean().optional(),
  priceSnapshotAsOf: isoDateTimeSchema.optional(),
});

export const hotelAvailabilityQuerySchema = z.object({
  checkIn: isoDateSchema,
  checkOut: isoDateSchema,
  roomCount: z.coerce.number().int().min(1).max(10),
  guestCount: z.coerce.number().int().min(1).max(20),
  parkingTag: z.string().min(1).optional(),
  priceMaxFen: z.coerce.number().int().min(0).optional(),
  // ── 重构 v2 §5.2：房态筛选增强 ──────────────────────────────
  hasBreakfast: z.coerce.boolean().optional(),
  /** 房型筛选：按房型编码精确匹配（如 AUTO-STD）；不传表示全部房型。 */
  roomTypeCode: z.string().min(1).max(32).optional(),
  /** 只看某一家酒店（详情页按日期查实时价用）；不传则全量检索。 */
  merchantId: uuidSchema.optional(),
  /** 酒店名称关键词（字面包含匹配，大小写不敏感）；不传表示不限。 */
  query: z.string().min(1).max(64).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
  latitude: z.coerce.number().min(-90).max(90).optional(),
  locale: localeSchema,
});

export const hotelAvailabilityResponseSchema = z.object({
  items: z.array(hotelChoiceSchema).max(120),
  inventoryAsOf: isoDateTimeSchema,
});

/**
 * 酒店可售方案（GET /hotels/:id/offers）。
 * 只读投影：不占库存，价格按逐晚聚合并乘房间数（ARCH_SPEC-hotel-booking-v2 §4.4）。
 */
export const hotelOfferNightSchema = z.object({
  date: isoDateSchema,
  basePriceFen: fenSchema,
  /** 方案调整价，可为负；base + adjustment 必须 >= 0 才会出售。 */
  adjustmentFen: z.number().int(),
  priceFen: fenSchema,
});

export const hotelOfferSchema = z.object({
  roomTypeId: uuidSchema,
  roomTypeCode: z.string().min(1).max(32),
  roomTypeName: z.string().min(1),
  capacity: z.number().int().min(1).max(20),
  ratePlanId: uuidSchema,
  ratePlanCode: z.string().min(1).max(32),
  ratePlanName: z.string().min(1),
  mealType: z.enum(['none', 'breakfast']),
  breakfastCount: z.number().int().min(0).max(8),
  cancellationPolicyCode: z.enum(['non_refundable', 'free_before_18_local_day_before', 'manual_review']),
  cancellationPolicySummary: z.string().nullable(),
  paymentMode: z.enum(['online_split', 'pay_at_hotel']),
  nights: z.number().int().min(1).max(31),
  nightly: z.array(hotelOfferNightSchema).min(1).max(31),
  roomAmountFen: fenSchema,
  totalFen: fenSchema,
  availableRooms: z.number().int().min(0),
  scarce: z.boolean(),
  // ── ARCH_SPEC-detail-pages-v1 §2.3 / §3.3：报价与押金快照（可选，旧客户端可忽略）──
  /** 报价生成时间；页面价不是锁价，过期必须刷新。 */
  quoteGeneratedAt: isoDateTimeSchema.optional(),
  /** 报价失效时间；过期返回 KTT_2101，不得沿用旧金额。 */
  quoteExpiresAt: isoDateTimeSchema.optional(),
  /** 押金（分）：随房费线上支付，退房原路退回。 */
  depositFen: fenSchema.optional(),
  /** 押金退款方式固定原路，后台不可改为现金退。 */
  depositRefundMode: z.literal('original_route').optional(),
  /** 到店应付（分）：线上支付时为 0，到店现付时为总额。 */
  payableAtHotelFen: fenSchema.optional(),
  /** 分账说明：平台不设资金池，支付宝直接分给商家。 */
  settlementNote: z.string().max(200).nullable().optional(),
});

export const hotelOffersQuerySchema = z.object({
  checkIn: isoDateSchema,
  checkOut: isoDateSchema,
  roomCount: z.coerce.number().int().min(1).max(10),
  guestCount: z.coerce.number().int().min(1).max(20),
  roomTypeId: uuidSchema.optional(),
  locale: localeSchema,
});

export const hotelOffersResponseSchema = z.object({
  merchantId: uuidSchema,
  items: z.array(hotelOfferSchema).max(200),
  pricedAt: isoDateTimeSchema,
});

/** 匿名/支付宝会话。 */
/** §7.3 入参仅 `{locale, channel:'h5'}`；已有访客身份只经 kt_vid Cookie 延续（审查 P1-4）。 */
export const anonymousSessionInputSchema = z.object({
  locale: localeSchema,
  channel: z.literal('h5'),
});
export const anonymousSessionDataSchema = z.object({
  visitorId: uuidSchema,
  locale: localeSchema,
  profileConsentRequired: z.boolean(),
});

export const alipaySessionInputSchema = z.object({
  authCode: z.string().min(1).max(512),
  locale: localeSchema,
});
export const alipaySessionDataSchema = z.object({
  visitorId: uuidSchema,
  accessToken: z.string().min(1),
  expiresIn: z.number().int().min(60),
});

export const preferencesInputSchema = z.object({
  locale: localeSchema.optional(),
  routeText: z.string().max(500).optional(),
  vehicleType: z.string().max(100).optional(),
  priceBand: priceBandSchema.optional(),
  profileConsent: z.boolean(),
  idempotencyKey: idempotencyKeySchema.optional(),
});
export const preferencesDataSchema = z.object({
  visitorId: uuidSchema,
  preferences: z.object({
    locale: localeSchema,
    routeText: z.string().nullable(),
    vehicleType: z.string().nullable(),
    priceBand: priceBandSchema.nullable(),
    profileConsent: z.boolean(),
  }),
});

/** 记忆（ARCH_SPEC §7.3 记忆端点 / 任务 29 Memory Gate 2）。 */
export const memoryItemTypeSchema = z.enum(['fact', 'summary']);
/** 列表可筛选状态（deleted 永不返回；superseded 为被覆盖留痕）。 */
export const memoryItemStatusSchema = z.enum(['candidate', 'active', 'superseded', 'disputed']);
/** 画像事实键白名单（与 §6 DDL 的 CHECK 一致，冻结）。 */
export const memoryFactKeySchema = z.enum([
  'route',
  'vehicle_type',
  'price_band',
  'hotel_preference',
  'shopping_preference',
  'dining_preference',
  'communication_preference',
]);
export const memoryFactSourceTypeSchema = z.enum([
  'preferences_api',
  'explicit_message',
  'completed_order',
  'behavior_inference',
  'operator_correction',
]);
/** 画像事实取值：受支持的白名单取值（非空文本 / 数字 / 布尔 / 对象）。 */
export const memoryValueSchema = z.union([
  z.string().min(1).max(500),
  z.number(),
  z.boolean(),
  z.record(z.string(), z.unknown()),
]);
/**
 * 访客可见记忆条目：只暴露白名单字段，已剥离任何内部提示文本 / 模型段落
 * （§7.3「仅返回当前访客且已去除内部提示文本」）。
 */
export const memoryItemSchema = z.object({
  id: uuidSchema,
  type: memoryItemTypeSchema,
  factKey: memoryFactKeySchema.nullable(),
  status: memoryItemStatusSchema,
  value: z.unknown(),
  locale: localeSchema.nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  source: z.object({
    type: memoryFactSourceTypeSchema.nullable(),
    messageId: uuidSchema.nullable(),
    entityType: z.string().nullable(),
    entityId: uuidSchema.nullable(),
  }),
  observedAt: isoDateTimeSchema,
  confirmedAt: isoDateTimeSchema.nullable(),
  updatedAt: isoDateTimeSchema,
});
export const memoriesQuerySchema = z.object({
  type: memoryItemTypeSchema.optional(),
  status: memoryItemStatusSchema.optional(),
  cursor: z.string().min(1).max(256).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export const memoriesDataSchema = z.object({
  items: z.array(memoryItemSchema),
  nextCursor: z.string().nullable(),
});
export const memoryCorrectInputSchema = z.object({
  value: memoryValueSchema,
  locale: localeSchema.optional(),
  expectedUpdatedAt: isoDateTimeSchema,
});
export const memoryCorrectDataSchema = z.object({ memory: memoryItemSchema });
export const memoryDeleteDataSchema = z.object({ id: uuidSchema, status: z.literal('deleted') });

/** 对话。 */
export const conversationCreateInputSchema = z.object({
  locale: localeSchema,
  channel: channelSchema,
});
export const conversationCreateDataSchema = z.object({
  conversationId: uuidSchema,
  state: z.literal('listening'),
});

export const conversationMessageInputSchema = z
  .object({
    clientMessageId: uuidSchema,
    text: z.string().min(1).max(2000).optional(),
    audioAssetId: uuidSchema.optional(),
    selectedChoiceId: z.string().min(1).max(128).optional(),
  })
  .refine((value) => Boolean(value.text) || Boolean(value.audioAssetId) || Boolean(value.selectedChoiceId), {
    message: 'text / audioAssetId / selectedChoiceId 至少提供一项',
  });

export const choiceSchema = z.object({
  choiceId: z.string().min(1),
  // v1.0.20：ride_request 为出行叫车单候选（非商家、非商品，location/merchantId 恒为 null）。
  kind: z.enum(['hotel', 'shopping_quote', 'merchant', 'ride_request']),
  title: z.string().min(1),
  subtitle: z.string().nullable(),
  priceFen: fenSchema.nullable(),
  // Task 33：refinement_exhausted 表示候选快照内已无满足项（choices 为空时的诊断原因）。
  reason: z.enum(['normal', 'insufficient_supply', 'refinement_exhausted']),
  /**
   * §7.3 地图位置：仅商家类候选（hotel / merchant）且坐标有效时填充；
   * 代搜报价等非商家候选恒为 null。坐标按 GCJ-02 解释。
   */
  location: merchantLocationSchema.nullable().default(null),
  /**
   * 商家类候选的商家 id：导航线索 POST /leads 需要 merchantId（§7.3 导航线索为 best-effort）。
   * 非商家候选为 null；可加性字段，向后兼容。
   */
  merchantId: uuidSchema.nullable().default(null),
  /**
   * 商品类候选（product → shopping_quote）的商品 id：点击结果直接跳商品详情页。
   * 非商品候选为 null；可加性字段，向后兼容。
   */
  productId: uuidSchema.nullable().default(null),
});

export const conversationMessageDataSchema = z.object({
  assistantMessage: z.object({
    messageId: uuidSchema,
    text: z.string(),
    locale: localeSchema,
    createdAt: isoDateTimeSchema,
  }),
  state: z.string().min(1),
  intent: z.string().nullable(),
  missingSlots: z.array(z.string()),
  choices: z.array(choiceSchema).max(3),
  fallback: z.boolean(),
  /** AI-Native：Need 草稿（仅业务意图）；向后兼容，缺省即旧行为。 */
  need: needSchema.nullable().optional(),
  /** 非敏感预填交接；澄清阶段为 null。页面只预填，不自动提交。 */
  handoff: handoffSchema.nullable().optional(),
});

export const conversationGetDataSchema = z.object({
  conversation: z.object({
    conversationId: uuidSchema,
    locale: localeSchema,
    channel: channelSchema,
    state: z.string(),
    status: z.enum(['active', 'completed', 'human_fallback', 'expired']),
    startedAt: isoDateTimeSchema,
    endedAt: isoDateTimeSchema.nullable(),
  }),
  messages: z.array(
    z.object({
      messageId: uuidSchema,
      role: z.enum(['user', 'assistant', 'tool', 'system']),
      text: z.string(),
      createdAt: isoDateTimeSchema,
    }),
  ),
});

/** 语音（ARCH_SPEC §7.3；供应商不可用时返回文字兜底）。 */
export const voiceTranscriptionDataSchema = z.object({
  audioAssetId: uuidSchema,
  text: z.string(),
  confidence: z.number().min(0).max(1),
});
export const voiceSynthesisInputSchema = z.object({
  text: z.string().min(1).max(500),
  locale: localeSchema,
  voice: z.string().max(64).optional(),
});
export const voiceSynthesisDataSchema = z.object({
  audioUrl: z.string().url().optional(),
  expiresAt: isoDateTimeSchema.optional(),
  browserSpeechFallback: z.boolean().optional(),
});

/**
 * 下单前二次验价（POST /hotel-orders/preview）。
 * 只读、不占库存；价变不报错，由前端展示差额后让用户确认（避免误用 KTT_2003 的状态语义）。
 */
export const hotelOrderPreviewInputSchema = z.object({
  merchantId: uuidSchema,
  roomTypeId: uuidSchema,
  ratePlanId: uuidSchema,
  checkIn: isoDateSchema,
  checkOut: isoDateSchema,
  guestCount: z.number().int().min(1).max(20),
  roomCount: z.number().int().min(1).max(10),
  locale: localeSchema,
  /** 客户端此前看到的应付总额（分）；用于判断是否变价。 */
  expectedTotalFen: fenSchema.optional(),
  /** 报价生成时间；超过 5 分钟视为过期，返回 KTT_2101。 */
  pricedAt: isoDateTimeSchema.optional(),
});

export const hotelOrderPreviewDataSchema = z.object({
  merchantId: uuidSchema,
  roomTypeId: uuidSchema,
  ratePlanId: uuidSchema,
  /** 与 expectedTotalFen 比较；未传 expectedTotalFen 时为 false。 */
  changed: z.boolean(),
  previousTotalFen: fenSchema.nullable(),
  currentTotalFen: fenSchema,
  roomAmountFen: fenSchema,
  nightly: z.array(hotelOfferNightSchema).min(1).max(31),
  availableRooms: z.number().int().min(0),
  paymentMode: z.enum(['online_split', 'pay_at_hotel']),
  cancellationPolicyCode: z.enum(['non_refundable', 'free_before_18_local_day_before', 'manual_review']),
  pricedAt: isoDateTimeSchema,
  /** 预览有效期（默认 5 分钟）。 */
  expiresAt: isoDateTimeSchema,
});

/** 住宿订单。 */
export const hotelOrderCreateInputSchema = z.object({
  roomTypeId: uuidSchema,
  checkIn: isoDateSchema,
  checkOut: isoDateSchema,
  guestCount: z.number().int().min(1).max(20),
  roomCount: z.number().int().min(1).max(10),
  contactName: z.string().max(100).optional(),
  contactPhone: z.string().max(32).optional(),
  specialRequests: z.string().max(500).optional(),
  /** V2：价格方案；不传则沿用旧口径（房型日价），保证旧客户端可继续下单。 */
  ratePlanId: uuidSchema.optional(),
  /** 预计到店时间 HH:MM。 */
  arrivalTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/).optional(),
});

export const hotelOrderSchema = z.object({
  orderId: uuidSchema,
  orderNo: z.string().min(1),
  merchantId: uuidSchema,
  roomTypeId: uuidSchema,
  checkIn: isoDateSchema,
  checkOut: isoDateSchema,
  guestCount: z.number().int(),
  roomCount: z.number().int(),
  nightlyPriceFen: fenSchema,
  roomAmountFen: fenSchema,
  depositFen: fenSchema,
  commissionFen: fenSchema,
  totalPayableFen: fenSchema,
  /** 下单当刻的逐日房价明细；历史订单为 null。 */
  priceSnapshot: z
    .array(z.object({ date: isoDateSchema, priceFen: fenSchema }))
    .nullable(),
  status: z.enum([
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
  ]),
  holdExpiresAt: isoDateTimeSchema.nullable(),
  version: z.number().int(),
  createdAt: isoDateTimeSchema,
});

export const hotelOrderCreateDataSchema = z.object({
  order: hotelOrderSchema,
  holdExpiresAt: isoDateTimeSchema,
  paymentRequired: z.literal(true),
});

export const paymentIntentInputSchema = z.object({
  returnPath: z.string().min(1).max(512),
  /** jsapi=小程序内支付（默认）；wap=H5 手机网站支付（返回收银台 URL）。 */
  tradeType: z.enum(['jsapi', 'wap']).optional(),
});
export const paymentIntentDataSchema = z.object({
  paymentNo: z.string().min(1),
  alipayTradeParams: z.record(z.string(), z.string()),
  expiresAt: isoDateTimeSchema,
});

export const paymentSummarySchema = z.object({
  paymentNo: z.string().min(1),
  status: z.enum(['created', 'pending', 'succeeded', 'failed', 'closed', 'refund_pending', 'refunded']),
  amountFen: fenSchema,
  paidAt: isoDateTimeSchema.nullable(),
});

export const paymentSplitSchema = z.object({
  recipientType: z.enum(['merchant', 'platform', 'fulfiller']),
  amountFen: fenSchema,
  status: z.enum(['pending', 'processing', 'succeeded', 'failed', 'reversed']),
});

export const hotelOrderGetDataSchema = z.object({
  order: hotelOrderSchema,
  payment: paymentSummarySchema.nullable(),
  splits: z.array(paymentSplitSchema),
});

/** 住宿评价（P1-08）：仅已完成订单可评一次；本期只收标签与 1–5 分项评分。 */
export const hotelOrderReviewInputSchema = z.object({
  ratings: z.object({
    overall: z.number().int().min(1).max(5),
    cleanliness: z.number().int().min(1).max(5).optional(),
    service: z.number().int().min(1).max(5).optional(),
    location: z.number().int().min(1).max(5).optional(),
    value: z.number().int().min(1).max(5).optional(),
  }),
  tags: z.array(z.string().min(1).max(32)).max(8).default([]),
  /** 文字评价（P2-01）：提交后进入待审核，审核通过才公开展示。 */
  text: z.string().trim().max(500).optional(),
});
export const hotelOrderReviewDataSchema = z.object({
  review: z.object({
    reviewId: uuidSchema,
    orderId: uuidSchema,
    ratings: z.record(z.string(), z.number()),
    tags: z.array(z.string()),
    status: z.enum(['pending', 'published', 'hidden']),
    createdAt: isoDateTimeSchema.nullable(),
  }),
  summary: z.object({
    reviewCount: z.number().int().min(0),
    ratingAvg: z.number().nullable(),
  }),
});

export const hotelOrderCancelInputSchema = z.object({ reasonCode: z.string().min(1).max(64) });
export const hotelOrderCancelDataSchema = z.object({
  order: hotelOrderSchema,
  refundStatus: z.enum(['none', 'pending', 'refunded']).optional(),
});

/** 购物代搜。 */
export const shoppingRequestInputSchema = z.object({
  conversationId: uuidSchema.optional(),
  locale: localeSchema,
  originalText: z.string().min(1).max(2000),
  specifications: z.record(z.string(), z.unknown()).optional(),
  budgetMinFen: fenSchema.optional(),
  budgetMaxFen: fenSchema.optional(),
  neededBy: isoDateSchema.optional(),
});
export const shoppingRequestDataSchema = z.object({
  requestId: uuidSchema,
  status: z.enum(['clarifying', 'searching', 'quoted', 'selected', 'dispatched', 'closed', 'cancelled']),
  missingSlots: z.array(z.string()),
});

/** 我的代搜需求列表（只读状态入口：会话内确认后可查询自身需求状态）。 */
export const shoppingRequestListItemSchema = z.object({
  requestId: uuidSchema,
  requestNo: z.string().min(1),
  status: z.enum(['clarifying', 'searching', 'quoted', 'selected', 'dispatched', 'closed', 'cancelled']),
  summary: z.string(),
  budgetMaxFen: fenSchema.nullable(),
  conversationId: uuidSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export const shoppingRequestListDataSchema = cursorPageSchema(shoppingRequestListItemSchema);

export const shoppingQuoteSchema = z.object({
  quoteId: uuidSchema,
  productId: uuidSchema.nullable(),
  title: z.string().min(1),
  itemPriceFen: fenSchema,
  estimatedShippingFen: fenSchema,
  serviceFeeFen: fenSchema,
  totalFen: fenSchema,
  expiresAt: isoDateTimeSchema,
  rank: z.number().int().min(1),
  // ── 重构 v2 §5.2：货源来源/配送/退款/图片 ──────────────────────
  sourceLabel: z.string().optional(),
  deliveryLabel: z.string().optional(),
  refundLabel: z.string().optional(),
  imageUrl: z.string().nullable().optional(),
});

export const shoppingSearchInputSchema = z.object({ refresh: z.boolean() });
export const shoppingSearchDataSchema = z.object({
  request: shoppingRequestDataSchema,
  // 重构 v2 §7：候选上限统一收紧为 3（三选一），客户端不得假设 5 条。
  quotes: z.array(shoppingQuoteSchema).max(3),
  searchMode: z.enum(['vector', 'keyword', 'official_api']),
});

export const shoppingSelectInputSchema = z.object({
  quoteId: uuidSchema,
  preferredFulfillerMerchantId: uuidSchema.optional(),
  /** 购买数量（1–99，缺省 1）；金额按 商品价 × 数量 计算。 */
  quantity: z.number().int().min(1).max(99).optional(),
});

export const dispatchTaskSchema = z.object({
  dispatchTaskId: uuidSchema,
  shoppingOrderId: uuidSchema,
  status: z.enum(['pending', 'assigned', 'accepted', 'rejected', 'in_progress', 'completed', 'cancelled']),
  assignedMerchantId: uuidSchema.nullable(),
  dueAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
});

export const shoppingOrderSchema = z.object({
  orderId: uuidSchema,
  orderNo: z.string().min(1),
  shoppingRequestId: uuidSchema,
  shoppingQuoteId: uuidSchema,
  fulfillerMerchantId: uuidSchema.nullable(),
  goodsAmountFen: fenSchema,
  shippingAmountFen: fenSchema,
  serviceFeeFen: fenSchema,
  platformFeeFen: fenSchema,
  fulfillerFeeFen: fenSchema,
  totalPayableFen: fenSchema,
  paymentMode: z.enum(['alipay_split', 'merchant_direct']),
  status: z.enum([
    'pending_quote',
    'pending_payment',
    'paid',
    'merchant_ordering',
    'shipped_to_merchant',
    'received_by_merchant',
    'ready_for_pickup',
    'delivered',
    'cancelled',
    'refund_pending',
    'refunded',
  ]),
  version: z.number().int(),
  createdAt: isoDateTimeSchema,
});

export const shoppingSelectDataSchema = z.object({
  shoppingOrder: shoppingOrderSchema,
  dispatchTask: dispatchTaskSchema,
});

export const shoppingOrderGetDataSchema = z.object({
  order: shoppingOrderSchema,
  quote: shoppingQuoteSchema.nullable(),
  dispatch: dispatchTaskSchema.nullable(),
  payment: paymentSummarySchema.optional(),
});

export const shoppingOrderCancelInputSchema = z.object({
  reasonCode: z.string().min(1).max(64).optional(),
});
export const shoppingOrderCancelDataSchema = z.object({ order: shoppingOrderSchema });
export const shoppingConfirmDeliveryInputSchema = z.object({ confirmation: z.literal(true) });
export const shoppingConfirmDeliveryDataSchema = z.object({ order: shoppingOrderSchema });

/** 线索。 */
export const leadInputSchema = z.object({
  merchantId: uuidSchema,
  conversationId: uuidSchema.optional(),
  // 重构 v2 §5.2：leadType 白名单固定为四类，非法值 KTT_1000。
  leadType: z.enum(['phone', 'navigation', 'detail_view', 'promotion_click']),
  sourceChannel: channelSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export const leadDataSchema = z.object({
  leadId: uuidSchema,
  actionUrl: z.string().nullable(),
});

/** 埋点。 */
export const analyticsEventInputSchema = z.object({
  eventId: uuidSchema,
  sessionId: uuidSchema,
  eventName: z.string().min(1).max(100),
  occurredAt: isoDateTimeSchema,
  locale: localeSchema.optional(),
  merchantId: uuidSchema.optional(),
  businessOrderId: uuidSchema.optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
});
export const analyticsBatchInputSchema = z.object({
  events: z.array(analyticsEventInputSchema).min(1).max(50),
});
export const analyticsBatchDataSchema = z.object({
  accepted: z.number().int().min(0),
  duplicates: z.number().int().min(0),
  rejected: z.number().int().min(0),
});

/** 我的订单。 */
export const myOrdersQuerySchema = z.object({
  type: z.enum(['hotel', 'shopping', 'ride']),
  cursor: z.string().min(1).optional(),
});
export const myOrderItemSchema = z.object({
  orderId: uuidSchema,
  orderNo: z.string().min(1),
  type: z.enum(['hotel', 'shopping', 'ride']),
  status: z.string(),
  totalPayableFen: fenSchema,
  createdAt: isoDateTimeSchema,
  // ── 重构 v2 §5.2：首页事项卡 / 详情跳转 ─────────────────────────
  title: z.string().optional(),
  subtitle: z.string().optional(),
  imageUrl: z.string().nullable().optional(),
  target: appTargetSchema.optional(),
});
export const myOrdersDataSchema = cursorPageSchema(myOrderItemSchema);

export const rateLimitInfoSchema = z.object({ limit: z.number().int(), remaining: z.number().int(), windowMs: z.number().int() });

export type MerchantCard = z.infer<typeof merchantCardSchema>;
export type HotelChoice = z.infer<typeof hotelChoiceSchema>;
export type HotelOrder = z.infer<typeof hotelOrderSchema>;
export type ShoppingOrder = z.infer<typeof shoppingOrderSchema>;
export * from './home.ts';
export type ConversationMessageData = z.infer<typeof conversationMessageDataSchema>;
export type Rate = z.infer<typeof rateSchema>;
