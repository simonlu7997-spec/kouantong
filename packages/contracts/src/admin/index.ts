/**
 * @ktt/contracts / admin —— 运营后台接口（ARCH_SPEC §7.5）
 * 仅 super_admin 可看审计；跨商家操作强制写审计前后值。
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
  priceBandSchema,
} from '../public/index.ts';
import {
  merchantTranslationSchema,
  recordStatusSchema,
  staffRoleSchema,
} from '../merchant/index.ts';

export const adminMerchantListQuerySchema = z.object({
  category: z.enum(['hotel', 'restaurant', 'leisure', 'shopping_fulfiller']).optional(),
  /** 三级类目树筛选：传 food / food.hotpot / food.hotpot.sichuan 都会包含后代。 */
  categoryCode: z.string().min(1).max(64).optional(),
  status: recordStatusSchema.optional(),
  query: z.string().max(100).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().min(1).optional(),
});

/** 管理端类目字典（三级树扁平返回，前端自行组树）。 */
export const adminMerchantCategorySchema = z.object({
  code: z.string(),
  level: z.number().int().min(1).max(3),
  parentCode: z.string().nullable(),
  nameZh: z.string(),
  nameRu: z.string().nullable(),
  nameKk: z.string().nullable(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
});
export const adminMerchantCategoryListDataSchema = z.object({
  items: z.array(adminMerchantCategorySchema),
});
export const adminMerchantListDataSchema = cursorPageSchema(merchantCardSchema);

export const adminMerchantCreateInputSchema = z.object({
  /**
   * 旧的四分类枚举（merchants.category 是 NOT NULL 的 PG enum，短期无法去掉）。
   * 新调用方只传 categoryCode，由服务端按一级前缀派生该字段；
   * 两者都不传时由服务端报 KTT_1000（schema 保持 ZodObject，不用 refine）。
   */
  category: z.enum(['hotel', 'restaurant', 'leisure', 'shopping_fulfiller']).optional(),
  /** 三级类目编码（merchant_categories.code）。列表与筛选都读这个字段。 */
  categoryCode: z.string().min(1).max(64).optional(),
  legalName: z.string().min(1).max(200),
  displayName: z.string().min(1).max(200),
  addressText: z.string().min(1).max(300),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  priceBand: priceBandSchema.nullable().optional(),
  contactPhone: z.string().max(32).optional(),
  halal: z.boolean().optional(),
  supportsKazakh: z.boolean().optional(),
  supportsRussian: z.boolean().optional(),
  parkingTags: z.array(z.string().max(32)).max(20).optional(),
  featureTags: z.array(z.string().max(32)).max(30).optional(),
  translations: z.array(merchantTranslationSchema.omit({ locale: true }).extend({ locale: localeSchema })).min(1),
  initialStaff: z
    .object({
      username: z.string().min(3).max(64),
      password: z.string().min(8).max(256),
      displayName: z.string().min(1).max(100),
      role: staffRoleSchema,
    })
    .optional(),
});
export const adminMerchantCreateDataSchema = z.object({
  merchant: merchantCardSchema.extend({ version: z.number().int() }),
  staffUser: z
    .object({ staffUserId: uuidSchema, username: z.string().min(1), role: staffRoleSchema })
    .optional(),
});

/** 商家子资源（媒体 / 证照 / 团购券 / 推荐项）通用路径参数。 */
export const adminMerchantSubPathParams = z.object({
  id: z.string().uuid(),
  subId: z.string().uuid(),
});

export const adminMerchantMediaInputSchema = z.object({
  kind: z.enum(['cover', 'gallery', 'menu', 'certificate']),
  url: z.string().min(1).max(1000),
  captionZh: z.string().max(200).optional(),
  licenseType: z.enum(['self_owned', 'merchant_granted', 'licensed', 'public_domain', 'amap_poi']),
  licenseRef: z.string().max(200).optional(),
  attribution: z.string().max(200).optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
});

export const adminMerchantLicenseInputSchema = z.object({
  licenseType: z.enum(['business_license', 'food_permit', 'fire_safety', 'alcohol', 'other']),
  licenseNo: z.string().max(100).optional(),
  issuedBy: z.string().max(100).optional(),
  validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  validTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  fileUrl: z.string().max(1000).optional(),
  status: z.enum(['pending', 'verified', 'expired', 'rejected']).optional(),
});

export const adminMerchantDealInputSchema = z.object({
  titleZh: z.string().min(1).max(200),
  titleRu: z.string().max(200).optional(),
  titleKk: z.string().max(200).optional(),
  priceFen: z.number().int().min(0),
  originalPriceFen: z.number().int().min(0).optional(),
  validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  validTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  terms: z.string().max(500).optional(),
  status: z.enum(['draft', 'active', 'expired', 'archived']).optional(),
});

export const adminMerchantHighlightInputSchema = z.object({
  kind: z.enum(['dish', 'service', 'feature']),
  nameZh: z.string().min(1).max(100),
  nameRu: z.string().max(100).optional(),
  nameKk: z.string().max(100).optional(),
  priceFen: z.number().int().min(0).optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
});

/** 批量复核：把高德导入的草稿商家批量转为上架 / 驳回归档。 */
export const adminMerchantBatchReviewInputSchema = z.object({
  merchantIds: z.array(z.string().uuid()).min(1).max(200),
  action: z.enum(['approve', 'reject']),
  reason: z.string().max(200).optional(),
});

export const adminMerchantPatchInputSchema = z.object({
  legalName: z.string().min(1).max(200).optional(),
  displayName: z.string().min(1).max(200).optional(),
  addressText: z.string().min(1).max(300).optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  priceBand: priceBandSchema.nullable().optional(),
  contactPhone: z.string().max(32).optional(),
  halal: z.boolean().optional(),
  supportsKazakh: z.boolean().optional(),
  supportsRussian: z.boolean().optional(),
  parkingTags: z.array(z.string().max(32)).max(20).optional(),
  featureTags: z.array(z.string().max(32)).max(30).optional(),
  verificationStatus: recordStatusSchema.optional(),
  status: recordStatusSchema.optional(),
  categoryCode: z.string().min(1).max(64).optional(),
  nameRu: z.string().max(200).nullable().optional(),
  nameKk: z.string().max(200).nullable().optional(),
  aliases: z.array(z.string().max(100)).max(20).optional(),
  branchName: z.string().max(100).nullable().optional(),
  province: z.string().max(50).nullable().optional(),
  city: z.string().max(50).nullable().optional(),
  district: z.string().max(50).nullable().optional(),
  businessArea: z.string().max(100).nullable().optional(),
  floor: z.string().max(50).nullable().optional(),
  shopNo: z.string().max(50).nullable().optional(),
  avgPriceFen: z.number().int().min(0).nullable().optional(),
  acceptsAlipay: z.boolean().optional(),
  acceptsWechat: z.boolean().optional(),
  acceptsCash: z.boolean().optional(),
  acceptsCard: z.boolean().optional(),
  invoiceSupported: z.boolean().optional(),
  reservationSupported: z.boolean().optional(),
  introZh: z.string().max(4000).nullable().optional(),
  introRu: z.string().max(4000).nullable().optional(),
  introKk: z.string().max(4000).nullable().optional(),
  confidence: z.number().int().min(0).max(100).optional(),
  facilities: z.array(z.string().max(64)).max(50).optional(),
  businessHours: z
    .array(
      z.object({
        weekday: z.number().int().min(0).max(6),
        isClosed: z.boolean(),
        openTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
        closeTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
      }),
    )
    .max(7)
    .optional(),
  translations: z.array(merchantTranslationSchema.omit({ locale: true }).extend({ locale: localeSchema })).optional(),
  version: z.number().int().min(1),
});
export const adminMerchantPatchDataSchema = z.object({
  merchant: merchantCardSchema.extend({ version: z.number().int(), verificationStatus: recordStatusSchema, status: recordStatusSchema }),
});

export const adminMerchantDeleteInputSchema = z.object({ reason: z.string().min(1).max(500) });
export const adminMerchantDeleteDataSchema = z.object({ status: z.literal('archived') });

export const adminOrderListQuerySchema = z.object({
  type: z.enum(['hotel', 'shopping']),
  status: z.string().min(1).optional(),
  merchantId: uuidSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  cursor: z.string().min(1).optional(),
});
export const adminOrderListItemSchema = z.object({
  orderId: uuidSchema,
  orderNo: z.string().min(1),
  type: z.enum(['hotel', 'shopping']),
  merchantId: uuidSchema.nullable(),
  status: z.string(),
  totalPayableFen: fenSchema,
  createdAt: isoDateTimeSchema,
});
export const adminOrderListDataSchema = cursorPageSchema(adminOrderListItemSchema);

export const adminHotelOrderOverrideInputSchema = z.object({
  action: z.enum(['confirm', 'cancel', 'refund']),
  reason: z.string().min(1).max(500),
});
export const adminHotelOrderOverrideDataSchema = z.object({ order: hotelOrderSchema });

export const adminDispatchListQuerySchema = z.object({
  status: z.string().min(1).optional(),
  merchantId: uuidSchema.optional(),
  overdueOnly: z.coerce.boolean().optional(),
  cursor: z.string().min(1).optional(),
});
export const adminDispatchListDataSchema = cursorPageSchema(dispatchTaskSchema);

export const adminDispatchAssignInputSchema = z.object({
  merchantId: uuidSchema,
  staffUserId: uuidSchema.optional(),
  dueAt: isoDateTimeSchema,
});
export const adminDispatchAssignDataSchema = z.object({ task: dispatchTaskSchema });

export const adminProductListQuerySchema = z.object({
  source: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/).optional(),
  category: z.string().max(64).optional(),
  status: recordStatusSchema.optional(),
  query: z.string().max(200).optional(),
  cursor: z.string().min(1).optional(),
});
export const adminProductSchema = z.object({
  productId: uuidSchema,
  sourcePlatform: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/),
  sourceProductId: z.string().min(1),
  categoryId: uuidSchema.nullable(),
  titleZh: z.string().min(1),
  sourceUrl: z.string().url(),
  minPriceFen: fenSchema.nullable(),
  maxPriceFen: fenSchema.nullable(),
  status: recordStatusSchema,
  lastSyncedAt: isoDateTimeSchema,
});
export const adminProductListDataSchema = cursorPageSchema(adminProductSchema);

export const adminProductPatchInputSchema = z.object({
  categoryId: uuidSchema.nullable().optional(),
  status: recordStatusSchema.optional(),
  attributesPatch: z.record(z.string(), z.unknown()).optional(),
});
export const adminProductPatchDataSchema = z.object({ product: adminProductSchema });

export const adminCatalogSyncJobInputSchema = z.object({
  source: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/),
  scope: z.string().min(1).max(100),
  mode: z.enum(['incremental', 'full']),
});
export const adminCatalogSyncJobDataSchema = z.object({
  jobId: uuidSchema,
  status: z.literal('queued'),
});

export const adminCatalogReindexInputSchema = z.object({
  locale: localeSchema.optional(),
  productIds: z.array(uuidSchema).max(500).optional(),
  changedOnly: z.literal(true),
});
export const adminCatalogReindexDataSchema = z.object({ jobId: uuidSchema });

export const adminConversationListQuerySchema = z.object({
  intent: z.string().max(64).optional(),
  outcome: z.enum(['clarify', 'choices', 'fulfilled', 'fallback', 'no_result']).optional(),
  locale: localeSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  cursor: z.string().min(1).optional(),
});
export const adminConversationListItemSchema = z.object({
  conversationId: uuidSchema,
  visitorId: uuidSchema,
  locale: localeSchema,
  state: z.string(),
  status: z.enum(['active', 'completed', 'human_fallback', 'expired']),
  lastIntent: z.string().nullable(),
  effective: z.boolean().nullable(),
  startedAt: isoDateTimeSchema,
});
export const adminConversationListDataSchema = cursorPageSchema(adminConversationListItemSchema);

export const adminConversationDetailDataSchema = z.object({
  conversation: z.object({
    conversationId: uuidSchema,
    visitorId: uuidSchema,
    locale: localeSchema,
    state: z.string(),
    status: z.enum(['active', 'completed', 'human_fallback', 'expired']),
    startedAt: isoDateTimeSchema,
  }),
  messages: z.array(
    z.object({
      messageId: uuidSchema,
      role: z.enum(['user', 'assistant', 'tool', 'system']),
      redactedText: z.string(),
      createdAt: isoDateTimeSchema,
    }),
  ),
  intentEvents: z.array(
    z.object({
      intent: z.string(),
      confidence: z.number().min(0).max(1),
      outcome: z.enum(['clarify', 'choices', 'fulfilled', 'fallback', 'no_result']),
      createdAt: isoDateTimeSchema,
    }),
  ),
  linkedOrders: z.array(
    z.object({ orderId: uuidSchema, orderNo: z.string().min(1), type: z.enum(['hotel', 'shopping']) }),
  ),
});

/** Phase 4：语义检索影子差异聚合查询（与主看板同区间）。 */
export const adminMerchantSearchShadowQuerySchema = z.object({
  from: isoDateSchema,
  to: isoDateSchema,
});

/**
 * Phase 4：语义检索影子差异聚合。
 * 只含受控枚举分布与比率；不含原文、商户名、价格、地址、坐标。
 */
export const adminMerchantSearchShadowSummarySchema = z.object({
  from: z.string(),
  to: z.string(),
  total: z.number().int().min(0),
  byDiffKind: z.array(z.object({ key: z.string(), count: z.number().int().min(0) })),
  byDomain: z.array(z.object({ key: z.string(), count: z.number().int().min(0) })),
  byLocale: z.array(z.object({ key: z.string(), count: z.number().int().min(0) })),
  /** 旧链路把 query 当店名的比例。 */
  legacyNameRate: z.number().min(0).max(1),
  /** 新链路改变实体类型的比例（误路由修正量）。 */
  correctedRate: z.number().min(0).max(1),
  /** 新旧一致的比例。 */
  unchangedRate: z.number().min(0).max(1),
  /** 解析降级比例。 */
  degradedRate: z.number().min(0).max(1),
  /** 带硬条件的样本比例。 */
  hardFilterRetainedRate: z.number().min(0).max(1),
});

export const adminAnalyticsOverviewQuerySchema = z.object({
  from: isoDateSchema,
  to: isoDateSchema,
  locale: localeSchema.optional(),
  channel: z.enum(['h5', 'alipay_mini', 'admin_assist']).optional(),
  merchantCategory: z.enum(['hotel', 'restaurant', 'leisure', 'shopping_fulfiller']).optional(),
});
/** 智能层 v1 §7.6：影子决策聚合（只含结构与比率，不含原文/PII）。 */
export const adminXiaoerShadowSummarySchema = z.object({
  from: z.string(),
  to: z.string(),
  total: z.number().int().min(0),
  byAct: z.array(z.object({ key: z.string(), count: z.number().int().min(0) })),
  byDecisionCode: z.array(z.object({ key: z.string(), count: z.number().int().min(0) })),
  byLocale: z.array(z.object({ key: z.string(), count: z.number().int().min(0) })),
  actSourceModelRate: z.number().min(0).max(1),
  codeSourceModelRate: z.number().min(0).max(1),
  codeAgreementRate: z.number().min(0).max(1).nullable(),
  lowConfidenceRate: z.number().min(0).max(1),
  averageConfidence: z.number().min(0).max(1).nullable(),
  missingCountHistogram: z.array(
    z.object({ key: z.number().int().min(0), count: z.number().int().min(0) }),
  ),
  /** 带新口径字段的样本数（老记录不参与任务指标）。 */
  metricsSample: z.number().int().min(0),
  /** 任务达成率：到达决策点的比例。 */
  taskCompletionRate: z.number().min(0).max(1),
  /** 到达决策点时的平均轮次（successful-turns-to-task）。 */
  averageTurnsToDecision: z.number().min(0).nullable(),
  /** 重复追问已问过槽位的比例（门槛 <2%）。 */
  repeatedClarificationRate: z.number().min(0).max(1),
  /** 关键槽位修正率。 */
  slotCorrectionRate: z.number().min(0).max(1),
  /** handoff 发出率。 */
  handoffRate: z.number().min(0).max(1),
  /** 被点击打开的 handoff 数（按 handoffId 去重）。 */
  handoffsOpened: z.number().int().min(0),
  /** 打开后出现「业务动作不确定」的 handoff 数。 */
  handoffsFailed: z.number().int().min(0),
  /** 错误 handoff 率 = failed / opened；无样本时为 null。 */
  errorHandoffRate: z.number().min(0).max(1).nullable(),
});

export const adminAnalyticsOverviewDataSchema = z.object({
  traffic: z.object({ visitors: z.number().int().min(0), sessions: z.number().int().min(0) }),
  funnels: z.array(z.object({ step: z.string(), count: z.number().int().min(0), rate: z.number().min(0).max(1) })),
  intents: z.array(z.object({ intent: z.string(), count: z.number().int().min(0) })),
  orders: z.object({ hotel: z.number().int().min(0), shopping: z.number().int().min(0) }),
  revenue: z.object({ gmvFen: fenSchema, commissionFen: fenSchema, serviceFeeFen: fenSchema }),
  topMerchants: z.array(z.object({ merchantId: uuidSchema, displayName: z.string(), leads: z.number().int() })),
  aggregatedAt: isoDateTimeSchema,
  xiaoerShadow: adminXiaoerShadowSummarySchema.optional(),
});

export const adminAuditLogListQuerySchema = z.object({
  actorId: uuidSchema.optional(),
  action: z.string().max(64).optional(),
  resourceType: z.string().max(64).optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  cursor: z.string().min(1).optional(),
});
export const adminAuditLogItemSchema = z.object({
  auditLogId: uuidSchema,
  actorType: z.enum(['staff', 'visitor', 'system']),
  actorId: uuidSchema.nullable(),
  action: z.string(),
  resourceType: z.string(),
  resourceId: uuidSchema.nullable(),
  requestId: uuidSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export const adminAuditLogListDataSchema = cursorPageSchema(adminAuditLogItemSchema);

/** 后台一键翻译（ARCH_SPEC §7 / 任务 27）：把中文字段译为 ru-RU / kk-KZ，仅供前端回填，不落库。 */
export const adminTranslateFieldsSchema = z.object({
  displayName: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(500).optional(),
  addressText: z.string().trim().max(300).optional(),
});

export const adminTranslateInputSchema = z.object({
  fields: adminTranslateFieldsSchema,
  // 仅允许 ru-RU / kk-KZ（中文为源语言）；去重后至少一个。
  targetLocales: z
    .array(z.enum(['ru-RU', 'kk-KZ']))
    .min(1)
    .max(2)
    .transform((values) => Array.from(new Set(values))),
  sourceLocale: z.literal('zh-CN'),
});

export const adminTranslateDataSchema = z.object({
  translations: z.record(
    z.enum(['ru-RU', 'kk-KZ']),
    z.object({
      displayName: z.string(),
      summary: z.string().optional(),
      addressText: z.string().optional(),
    }),
  ),
});

export const adminWriteHeadersSchema = z.object({ idempotencyKey: idempotencyKeySchema });
export * from './promotions.ts';
export const adminMerchantPathSchema = z.object({ id: uuidSchema });
export const adminHotelOrderPathSchema = z.object({ id: uuidSchema });
export const adminDispatchPathSchema = z.object({ id: uuidSchema });
export const adminProductPathSchema = z.object({ id: uuidSchema });

/** 代搜商品详情后台入参（ARCH_SPEC-detail-pages-v1 §4.4）。字段全可选，按需更新。 */
export const adminProductDetailProfileInputSchema = z.object({
  sourceItemRef: z.string().max(200).optional(),
  sourceAuthorizationStatus: z.enum(['authorized', 'pending', 'revoked']).optional(),
  sales30d: z.number().int().min(0).nullable().optional(),
  quoteExpiresAt: z.string().datetime({ offset: true }).optional(),
  freightFen: z.number().int().min(0).optional(),
  serviceFeeFen: z.number().int().min(0).optional(),
  deliveryDaysMin: z.number().int().min(0).max(90).nullable().optional(),
  deliveryDaysMax: z.number().int().min(0).max(90).nullable().optional(),
  deliveryPointType: z.enum(['hotel_frontdesk', 'cooperation_zone_point', 'unknown']).optional(),
  translations: z
    .array(
      z.object({
        locale: localeSchema,
        translatedTitle: z.string().max(200).nullable().optional(),
        recommendationReason: z.string().max(320).nullable().optional(),
        deliveryNote: z.string().max(240).nullable().optional(),
        translationStatus: z.enum(['human', 'machine_draft', 'fallback_zh']).optional(),
      }),
    )
    .max(3)
    .optional(),
  skus: z
    .array(
      z.object({
        sourceSkuRef: z.string().min(1).max(120),
        priceFen: z.number().int().min(0),
        stockState: z.enum(['available', 'low', 'unavailable', 'unknown']),
        sortOrder: z.number().int().min(0).optional(),
        translations: z
          .array(
            z.object({
              locale: localeSchema,
              label: z.string().min(1).max(80),
              plainHint: z.string().max(160).nullable().optional(),
            }),
          )
          .max(3)
          .optional(),
      }),
    )
    .max(50)
    .optional(),
  attributes: z
    .array(
      z.object({
        attributeCode: z.string().min(1).max(64),
        sortOrder: z.number().int().min(0).optional(),
        values: z
          .array(
            z.object({
              locale: localeSchema,
              name: z.string().min(1).max(80),
              value: z.string().min(1).max(200),
              unit: z.string().max(16).nullable().optional(),
            }),
          )
          .max(3),
      }),
    )
    .max(20)
    .optional(),
  disclosures: z
    .array(
      z.object({
        disclosureCode: z.string().min(1).max(64),
        requiredAck: z.boolean().default(false),
        sortOrder: z.number().int().min(0).optional(),
        texts: z
          .array(
            z.object({
              locale: localeSchema,
              text: z.string().min(1).max(400),
            }),
          )
          .max(3),
      }),
    )
    .max(10)
    .optional(),
});

export const adminProductDetailProfileDataSchema = z.object({
  productId: uuidSchema,
  profile: z
    .object({
      sourceItemRef: z.string(),
      sourceAuthorizationStatus: z.enum(['authorized', 'pending', 'revoked']),
      sales30d: z.number().int().nullable(),
      quoteGeneratedAt: isoDateTimeSchema.nullable(),
      quoteExpiresAt: isoDateTimeSchema,
      freightFen: z.number().int(),
      serviceFeeFen: z.number().int(),
      deliveryDaysMin: z.number().int().nullable(),
      deliveryDaysMax: z.number().int().nullable(),
      deliveryPointType: z.enum(['hotel_frontdesk', 'cooperation_zone_point', 'unknown']),
    })
    .nullable(),
  translations: z.array(z.object({
    locale: localeSchema,
    translatedTitle: z.string().nullable(),
    recommendationReason: z.string().nullable(),
    deliveryNote: z.string().nullable(),
    translationStatus: z.enum(['human', 'machine_draft', 'fallback_zh']),
  })),
  skus: z.array(z.object({
    skuId: uuidSchema,
    sourceSkuRef: z.string(),
    priceFen: z.number().int(),
    stockState: z.enum(['available', 'low', 'unavailable', 'unknown']),
    labels: z.array(z.object({
      locale: localeSchema,
      label: z.string(),
      plainHint: z.string().nullable(),
    })),
  })),
  attributes: z.array(z.object({
    attributeId: uuidSchema,
    attributeCode: z.string(),
    values: z.array(z.object({
      locale: localeSchema,
      name: z.string(),
      value: z.string(),
      unit: z.string().nullable(),
    })),
  })),
  disclosures: z.array(z.object({
    disclosureId: uuidSchema,
    disclosureCode: z.string(),
    requiredAck: z.boolean(),
    texts: z.array(z.object({ locale: localeSchema, text: z.string() })),
  })),
});
export const adminConversationPathSchema = z.object({ id: uuidSchema });

/** 商户详情档案后台入参（ARCH_SPEC-detail-pages-v1 §4.2）。字段全部可选，按需更新。 */
export const adminMerchantDetailProfileInputSchema = z.object({
  halalLevel: z.enum(['certified', 'self_declared', 'pending', 'non_halal']).optional(),
  halalEvidenceRef: z.string().max(120).nullable().optional(),
  largeTableCapacity: z.number().int().min(1).max(99).nullable().optional(),
  russianMenuState: z.enum(['yes', 'no', 'partial', 'unknown']).optional(),
  cardPaymentState: z.enum(['yes', 'no', 'partial', 'unknown']).optional(),
  originDriveMinutes: z.number().int().min(0).max(180).nullable().optional(),
  metricsVerifiedAt: z.string().datetime({ offset: true }).nullable().optional(),
  translations: z
    .array(
      z.object({
        locale: localeSchema,
        translatedName: z.string().max(80).nullable().optional(),
        routeHint: z.string().max(160).nullable().optional(),
        checkoutDisclosure: z.string().max(240).nullable().optional(),
      }),
    )
    .max(3)
    .optional(),
});

/** 商户详情档案读模型（后台）。 */
export const adminMerchantDetailProfileSchema = z.object({
  merchantId: uuidSchema,
  halalLevel: z.enum(['certified', 'self_declared', 'pending', 'non_halal']),
  halalEvidenceRef: z.string().nullable(),
  largeTableCapacity: z.number().int().nullable(),
  russianMenuState: z.enum(['yes', 'no', 'partial', 'unknown']),
  cardPaymentState: z.enum(['yes', 'no', 'partial', 'unknown']),
  originDriveMinutes: z.number().int().nullable(),
  checkoutMode: z.enum(['pay_merchant', 'unknown']),
  metricsVerifiedAt: isoDateTimeSchema.nullable(),
  updatedAt: isoDateTimeSchema.nullable(),
  translations: z
    .array(
      z.object({
        locale: localeSchema,
        translatedName: z.string().nullable(),
        routeHint: z.string().nullable(),
        checkoutDisclosure: z.string().nullable(),
      }),
    )
    .max(3),
});

export const adminMerchantDetailProfileDataSchema = z.object({
  profile: adminMerchantDetailProfileSchema.nullable(),
});
