/**
 * @ktt/contracts / public / detail —— 三类详情页契约（ARCH_SPEC-detail-pages-v1 §3）
 *
 * 覆盖商户详情、酒店详情、商品详情（代搜）的读模型、评价、留资与客服配置。
 * 约束：
 * - 不返回精确经纬度与完整地址，导航只给 POI 引用或短期令牌。
 * - 金额一律为分，字段统一 *Fen 后缀。
 * - 商户与商品只有 call / navigate / submitLead，不含支付或购物车动作。
 * - 缺译文回退 zh-CN 并显式返回 translationStatus，禁止客户端猜测。
 */
import { z } from 'zod';
import { fenSchema, isoDateTimeSchema, localeSchema, uuidSchema } from '../common/index.ts';

/** 内容语言状态：人工译文 / 机翻草稿 / 回退中文。 */
export const detailTranslationStatusSchema = z.enum(['human', 'machine_draft', 'fallback_zh']);

/** 清真等级（设计稿 04 硬条件四格）。 */
export const halalLevelSchema = z.enum(['certified', 'self_declared', 'pending', 'non_halal']);

/** 通用三态能力：有 / 无 / 时段性或不稳定 / 待确认。 */
export const capabilityStateSchema = z.enum(['yes', 'no', 'partial', 'unknown']);

/** 图片场景类型（模块 01 的固定顺序依据）。 */
export const detailSceneTypeSchema = z.enum([
  'storefront',
  'interior',
  'dish',
  'route_landmark',
  'room',
  'bathroom',
  'parking',
  'gallery',
]);

/** 图片授权状态；未授权不得发布到 C 端。 */
export const mediaAuthorizationStatusSchema = z.enum(['authorized', 'pending', 'revoked']);

/** 营业状态（模块 03）。 */
export const openStateSchema = z.enum(['open', 'closed', 'closing_soon', 'unknown']);

/** 商品库存状态（模块 06/状态表）。 */
export const stockStateSchema = z.enum(['available', 'low', 'unavailable', 'unknown']);

/** 交付点类型（模块 05）。 */
export const deliveryPointTypeSchema = z.enum(['hotel_frontdesk', 'cooperation_zone_point', 'unknown']);

/** 评价翻译状态；ai_translated 必须在 UI 打角标。 */
export const reviewTranslationStatusSchema = z.enum(['original', 'ai_translated', 'unavailable']);

/** 页面允许动作；商户/商品不含 book 或支付类动作。 */
export const detailActionSchema = z.enum(['call', 'navigate', 'submitLead', 'selectOffer', 'book']);

/** 详情页图片项。 */
export const detailMediaItemSchema = z.object({
  url: z.string().url(),
  sceneType: detailSceneTypeSchema,
  authorizationStatus: mediaAuthorizationStatusSchema,
  caption: z.string().max(160).nullable(),
});

/** 评价摘要：样本量为零时不伪造评分。 */
export const detailReviewSummarySchema = z.object({
  average: z.number().min(0).max(5).nullable(),
  sampleCount: z.number().int().min(0),
  sourceLabel: z.string().min(1),
  /** 官方平台好评率（0–100）；无商家评价时为 null。 */
  goodRate: z.number().min(0).max(100).nullable().default(null),
});

/** 单条司机评价。 */
export const detailReviewSchema = z.object({
  reviewId: uuidSchema,
  authorMasked: z.string().min(1).max(32),
  score: z.number().int().min(1).max(5),
  tags: z.array(z.string()).max(12),
  originalText: z.string().max(2000),
  originalLocale: localeSchema,
  displayText: z.string().max(2000),
  translationStatus: reviewTranslationStatusSchema,
  verified: z.boolean(),
  createdAt: isoDateTimeSchema,
});

/** 评价分页。 */
export const detailReviewListResponseSchema = z.object({
  items: z.array(detailReviewSchema),
  nextCursor: z.string().nullable(),
});

/** 游标分页查询。 */
export const detailReviewQuerySchema = z.object({
  locale: localeSchema,
  cursor: z.string().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** 商户详情：硬条件四格。 */
export const merchantHardConditionsSchema = z.object({
  halalLevel: halalLevelSchema,
  largeTableCapacity: z.number().int().min(1).max(99).nullable(),
  russianMenuState: capabilityStateSchema,
  cardPaymentState: capabilityStateSchema,
});

/** 商户详情：三个硬指标。 */
export const merchantMetricsSchema = z.object({
  pricePerPersonFen: fenSchema.nullable(),
  driveMinutesFromOrigin: z.number().int().min(0).max(180).nullable(),
  openState: openStateSchema,
  closesAt: z.string().max(5).nullable(),
  /** 人工维护或发布快照时间；null 表示未核验。 */
  metricsVerifiedAt: isoDateTimeSchema.nullable(),
});

/** 商户详情：结账披露（司机服务费恒为 0）。 */
export const merchantCheckoutDisclosureSchema = z.object({
  driverServiceFeeFen: z.literal(0),
  payAtStore: z.boolean(),
  text: z.string().max(240),
});

/** 商户详情专用投影（挂在 GET /merchants/:id 的可选字段）。 */
export const merchantDetailProfileSchema = z.object({
  originalName: z.string().min(1),
  translatedName: z.string().min(1).nullable(),
  translationStatus: detailTranslationStatusSchema,
  hardConditions: merchantHardConditionsSchema,
  metrics: merchantMetricsSchema,
  gallery: z.array(detailMediaItemSchema).max(20),
  routeHint: z.string().max(160).nullable(),
  checkoutDisclosure: merchantCheckoutDisclosureSchema,
  facilities: z.array(z.string()).max(24),
  reviewsSummary: detailReviewSummarySchema,
});

/** 商户咨询留资入参。 */
export const merchantLeadInputSchema = z.object({
  headcount: z.number().int().min(1).max(50),
  budgetFen: fenSchema.nullable(),
  preferenceTags: z.array(z.string().max(32)).max(8).default([]),
  /** 可选回拨电话；服务端加密存储，不回显明文。 */
  contactPhone: z.string().min(5).max(32).nullable().default(null),
  note: z.string().max(300).nullable().default(null),
});

/** 留资创建结果（不产生订单）。 */
export const detailLeadCreatedDataSchema = z.object({
  leadId: uuidSchema,
  status: z.enum(['new', 'contacted', 'closed', 'expired']),
  expiresAt: isoDateTimeSchema,
});

/** 小二哥建议入参（只组合真实菜单，不生成价格与库存）。 */
export const merchantRecommendationInputSchema = z.object({
  headcount: z.number().int().min(1).max(50),
  budgetFen: fenSchema.nullable(),
  tasteTags: z.array(z.string().max(32)).max(8).default([]),
});

/** 小二哥建议结果；degraded 表示走规则而非模型。 */
export const merchantRecommendationDataSchema = z.object({
  suggestionText: z.string().max(400),
  suggestedOfferingIds: z.array(uuidSchema).max(10),
  degraded: z.boolean(),
});

/** 酒店详情：硬条件四格。 */
export const hotelHardConditionsSchema = z.object({
  parkingVehicleClass: z.enum(['car_only', 'van', 'trailer', 'unknown']),
  russianFrontdeskState: capabilityStateSchema,
  hotWaterState: z.enum(['all_day', 'limited', 'unknown']),
  /** 登记材料提示；不存证件内容。 */
  registrationMaterialState: z.enum(['passport_only', 'passport_with_visa', 'unknown']),
});

/** 酒店详情：三指标。 */
export const hotelMetricsSchema = z.object({
  bedPriceFen: fenSchema.nullable(),
  driveMinutesFromOrigin: z.number().int().min(0).max(180).nullable(),
  frontdeskLive: z.boolean().nullable(),
  availableTonight: z.boolean().nullable(),
});

/** 酒店入住政策投影。 */
export const hotelStayPolicySchema = z.object({
  checkInTime: z.string().max(5).nullable(),
  checkOutTime: z.string().max(5).nullable(),
  depositFen: fenSchema.nullable(),
  depositRefundMode: z.literal('original_route'),
  paymentMode: z.enum(['online_alipay', 'pay_at_store', 'unknown']),
  depositNote: z.string().max(240).nullable(),
});

/** 酒店房型卡（司机化三类）。 */
export const hotelDetailRoomTypeSchema = z.object({
  roomTypeId: uuidSchema,
  name: z.string().min(1),
  roomClass: z.enum(['bed', 'room', 'hourly', 'unknown']),
  priceFen: fenSchema,
  unit: z.enum(['per_bed', 'per_room', 'per_4h']),
  includes: z.array(z.string()).max(12),
  remaining: z.number().int().min(0).nullable(),
});

/** 酒店详情专用投影。 */
export const hotelDetailProfileSchema = z.object({
  originalName: z.string().min(1),
  translatedName: z.string().min(1).nullable(),
  translationStatus: detailTranslationStatusSchema,
  hardConditions: hotelHardConditionsSchema,
  metrics: hotelMetricsSchema,
  stayPolicy: hotelStayPolicySchema,
  roomTypes: z.array(hotelDetailRoomTypeSchema).max(10),
  gallery: z.array(detailMediaItemSchema).max(20),
  parkingNote: z.string().max(160).nullable(),
  facilities: z.array(z.string()).max(24),
  reviewsSummary: detailReviewSummarySchema,
});

/** 酒店独立详情投影（ARCH_SPEC-detail-pages-v1 §3.2 GET /hotels/{id}）。 */
export const hotelDetailSchema = z.object({
  merchantId: uuidSchema,
  displayName: z.string().min(1),
  addressText: z.string().nullable(),
  /** 兼容既有地图组件的坐标字段；后续迁移到外部 POI 引用。 */
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  profile: hotelDetailProfileSchema,
});

/** 商品报价快照（不可变；过期必须刷新）。 */
export const productQuoteSchema = z.object({
  goodsFen: fenSchema,
  freightFen: fenSchema,
  serviceFeeFen: fenSchema,
  totalFen: fenSchema,
  currency: z.literal('CNY'),
  generatedAt: isoDateTimeSchema,
  expiresAt: isoDateTimeSchema,
});

/** 商品推荐卡（只陈述可核验事实）。 */
export const productRecommendationSchema = z.object({
  reasonText: z.string().max(320),
  factTags: z.array(z.string().max(32)).max(8),
  degraded: z.boolean(),
});

/** 商品交付三段条。 */
export const productDeliverySchema = z.object({
  daysMin: z.number().int().min(0).max(90).nullable(),
  daysMax: z.number().int().min(0).max(90).nullable(),
  pointType: deliveryPointTypeSchema,
  note: z.string().max(240),
});

/** 商品 SKU。 */
export const productSkuSchema = z.object({
  skuId: uuidSchema,
  label: z.string().min(1).max(80),
  plainHint: z.string().max(160).nullable(),
  priceFen: fenSchema,
  stockState: stockStateSchema,
});

/** 商品参数（结构化，单位归一）。 */
export const productAttributeSchema = z.object({
  code: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  value: z.string().min(1).max(200),
  unit: z.string().max(16).nullable(),
});

/** 风险披露项；requiredAck 为 true 时付款/提交前必须显式确认。 */
export const productDisclosureSchema = z.object({
  code: z.string().min(1).max(64),
  text: z.string().min(1).max(400),
  requiredAck: z.boolean(),
});

/** 商品详情投影。 */
export const productDetailSchema = z.object({
  productId: uuidSchema,
  /** 官方商品页地址：用于详情页「去查看详情」。 */
  sourceUrl: z.string().min(1).nullable().optional(),
  originalTitle: z.string().min(1),
  translatedTitle: z.string().min(1).nullable(),
  translationStatus: detailTranslationStatusSchema,
  media: z.array(detailMediaItemSchema).max(12),
  quote: productQuoteSchema,
  recommendation: productRecommendationSchema,
  delivery: productDeliverySchema,
  skus: z.array(productSkuSchema).max(50),
  attributes: z.array(productAttributeSchema).max(20),
  disclosures: z.array(productDisclosureSchema).max(10),
  reviewsSummary: detailReviewSummarySchema,
  actions: z.array(detailActionSchema),
});

/** 商品代搜留资入参。 */
export const productLeadInputSchema = z.object({
  skuId: uuidSchema.nullable().default(null),
  /** 用户不确定型号时的追问标记，与 skuId 互斥。 */
  skuUncertain: z.boolean().default(false),
  budgetFen: fenSchema.nullable(),
  hotelRef: uuidSchema.nullable().default(null),
  contactPhone: z.string().min(5).max(32).nullable().default(null),
  note: z.string().max(300).nullable().default(null),
});

/** 候选替代品（超预算 / 断货时使用）。 */
export const productAlternativeSchema = z.object({
  productId: uuidSchema,
  title: z.string().min(1),
  totalFen: fenSchema,
  stockState: stockStateSchema,
});

export const productAlternativesResponseSchema = z.object({
  items: z.array(productAlternativeSchema).max(20),
});

/** 详情页客服配置（号码来自受控配置，不写入文案）。 */
export const detailContactConfigSchema = z.object({
  phone: z.string().min(5).max(32),
  serviceHours: z.string().max(80),
  locale: localeSchema,
});
