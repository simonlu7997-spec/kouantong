/**
 * @ktt/contracts / webhooks —— Webhook 与内部接口（ARCH_SPEC §7.6）
 * 支付宝通知：原文 + 签名头，验签失败返回 KTT_2502，金额/商户不匹配返回 KTT_2503。
 */
import { z } from 'zod';

export const alipayNotificationHeadersSchema = z.object({
  'alipay-signature': z.string().min(1).optional(),
  'alipay-sign-type': z.string().min(1).optional(),
  'alipay-timestamp': z.string().min(1).optional(),
  'alipay-nonce': z.string().min(1).optional(),
  'alipay-app-id': z.string().min(1).optional(),
  sign: z.string().min(1).optional(),
  sign_type: z.string().min(1).optional(),
});

/** 支付宝异步通知：字段随产品演进，核心字段强校验，其余透传。 */
export const alipayNotificationPayloadSchema = z
  .object({
    notify_id: z.string().min(1),
    notify_type: z.string().min(1),
    out_trade_no: z.string().min(1),
    trade_no: z.string().min(1).optional(),
    trade_status: z.string().min(1),
    total_amount: z.string().regex(/^\d+(\.\d{1,2})?$/),
    seller_id: z.string().min(1).optional(),
    app_id: z.string().min(1).optional(),
    charset: z.string().optional(),
    sign: z.string().optional(),
    sign_type: z.string().optional(),
  })
  .passthrough();

export const alipayNotificationResponseSchema = z.literal('success');

export const refundNotificationPayloadSchema = alipayNotificationPayloadSchema.extend({
  refund_status: z.string().min(1).optional(),
});

export const healthLiveDataSchema = z.object({ status: z.literal('ok') });

/** /health/ready：任一关键项失败即 503（ARCH_SPEC §7.6）。 */
export const healthReadyDataSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  database: z.enum(['ok', 'down']),
  migrations: z.enum(['ok', 'pending', 'drift']),
  pgvector: z.enum(['ok', 'down']),
  worker: z.enum(['ok', 'down', 'unknown']),
  /** 后台任务消费者最近一次成功 tick 的 ISO 时间戳；从未 tick 为 null。 */
  workerLastTickAt: z.string().datetime().nullable().optional(),
});

export const metricsResponseSchema = z.string();
