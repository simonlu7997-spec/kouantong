/**
 * @ktt/contracts / public / home —— 首页聚合与推广投放（ARCH_SPEC_redesign_v2 §5.1）
 */
import { z } from 'zod';
import {
  appTargetSchema,
  localeSchema,
  promotionPlacementSchema,
  uuidSchema,
  isoDateTimeSchema,
} from '../common/index.ts';

/** GET /api/v1/home 请求。 */
export const homeQuerySchema = z.object({
  locale: localeSchema,
  // 查询串一律以字符串传入，必须 coerce；否则带坐标的请求会被 KTT_1000 拒绝，
  // 导致 location.source 永远停在 default、distanceBasis 永远 unknown（§7.17）。
  longitude: z.coerce.number().min(-180).max(180).optional(),
  latitude: z.coerce.number().min(-90).max(90).optional(),
});

export const homeLocationSchema = z.object({
  label: z.string().min(1),
  source: z.enum(['default', 'authorized_location']),
});

export const homeNotificationSchema = z.object({
  id: uuidSchema,
  type: z.enum(['order', 'system']),
  title: z.string().min(1),
  occurredAt: isoDateTimeSchema,
  target: appTargetSchema.optional(),
});

export const homeActiveItemSchema = z.object({
  id: uuidSchema,
  type: z.enum(['hotel_order', 'shopping_request', 'shopping_order', 'ride_request']),
  status: z.string(),
  title: z.string().min(1),
  subtitle: z.string(),
  imageUrl: z.string().optional(),
  target: appTargetSchema,
});

export const homeNearbyItemSchema = z.object({
  merchantId: uuidSchema,
  categoryCode: z.string(),
  displayName: z.string().min(1),
  imageUrl: z.string().optional(),
  distanceMeters: z.number().int().min(0).optional(),
  distanceBasis: z.enum(['user', 'port', 'unknown']),
  priceSummary: z.string().optional(),
  availabilityLabel: z.string().optional(),
  rating: z.number().min(0).max(5).optional(),
  target: appTargetSchema,
});

export const homeDataSchema = z.object({
  location: homeLocationSchema,
  notifications: z.object({
    unreadCount: z.number().int().min(0),
    items: z.array(homeNotificationSchema),
  }),
  activeItems: z.array(homeActiveItemSchema),
  nearby: z.array(homeNearbyItemSchema),
  generatedAt: isoDateTimeSchema,
});

/** GET /api/v1/promotions 请求与返回。 */
export const promotionListQuerySchema = z.object({
  placement: promotionPlacementSchema,
  locale: localeSchema,
  merchantCategory: z.string().max(64).optional(),
});

export const promotionCardSchema = z.object({
  campaignId: uuidSchema,
  placement: promotionPlacementSchema,
  sponsorLabel: z.string().min(1),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  ctaLabel: z.string().min(1),
  imageUrl: z.string().optional(),
  targetType: z.enum(['external_url', 'app_target']),
  targetValue: z.string().min(1),
  target: appTargetSchema.optional(),
});

export const promotionListDataSchema = z.object({
  items: z.array(promotionCardSchema).max(1),
});
