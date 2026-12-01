/**
 * @ktt/contracts / admin / promotions —— 推广后台 CRUD（ARCH_SPEC_redesign_v2 §5.1.3）
 */
import { z } from 'zod';
import {
  idempotencyKeySchema,
  localeSchema,
  promotionPlacementSchema,
  promotionStatusSchema,
  promotionTargetTypeSchema,
  isoDateTimeSchema,
  uuidSchema,
} from '../common/index.ts';

export const adminPromotionListQuerySchema = z.object({
  status: promotionStatusSchema.optional(),
  placement: promotionPlacementSchema.optional(),
  from: isoDateTimeSchema.optional(),
  to: isoDateTimeSchema.optional(),
  cursor: z.string().min(1).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});

export const adminPromotionTranslationSchema = z.object({
  locale: localeSchema,
  sponsorLabel: z.string().min(1).max(40),
  title: z.string().min(1).max(100),
  subtitle: z.string().max(160).optional(),
  ctaLabel: z.string().min(1).max(24),
});

export const adminPromotionBaseSchema = z.object({
  campaignCode: z.string().regex(/^[A-Z0-9_]{3,48}$/),
  advertiserName: z.string().min(1).max(120),
  placement: promotionPlacementSchema,
  targetType: promotionTargetTypeSchema,
  targetValue: z.string().min(1).max(500),
  imageUrl: z.string().url().optional(),
  merchantId: uuidSchema.optional(),
  sourcePlatformCode: z.string().max(64).optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  startsAt: isoDateTimeSchema,
  endsAt: isoDateTimeSchema,
  translations: z.array(adminPromotionTranslationSchema).length(3),
});

export const adminPromotionCreateInputSchema = adminPromotionBaseSchema;

export const adminPromotionPatchInputSchema = adminPromotionBaseSchema.partial().extend({
  version: z.number().int().min(1),
});

export const adminPromotionDeleteInputSchema = z.object({ reason: z.string().max(200).optional() });

export const adminPromotionItemSchema = adminPromotionBaseSchema.extend({
  id: uuidSchema,
  status: promotionStatusSchema,
  version: z.number().int(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});

export const adminPromotionListDataSchema = z.object({
  items: z.array(adminPromotionItemSchema),
  nextCursor: z.string().nullable(),
});

export const adminPromotionWriteHeadersSchema = z.object({ idempotencyKey: idempotencyKeySchema });
