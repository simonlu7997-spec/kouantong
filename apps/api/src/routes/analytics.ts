/**
 * @ktt/api / routes/analytics —— 埋点批量接收（ARCH_SPEC §7.3 POST /events/batch / Task 23）。
 *
 * - 鉴权：访客 Cookie kt_vid、小程序访客 Bearer，或后台员工 Bearer（channel 由上下文推导）；
 * - 逐条幂等（event_id 唯一）、隐私净化、单批最多 50 条；限流沿用全局 @fastify/rate-limit（KTT_1100）。
 */
import { z } from 'zod';
import { KttError } from '@ktt/contracts';
import { BATCH_MAX_EVENTS, type AnalyticsChannel } from '@ktt/domain-analytics';
import type { AnalyticsUseCases } from '../bootstrap/analytics.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { envelope } from '../plugins/errors.ts';

export interface AnalyticsRouteDeps {
  analytics: AnalyticsUseCases;
}

/** 宽校验信封：单条事件由领域层逐条校验并计入 rejected（契约返回 {accepted,duplicates,rejected}）。 */
const bodySchema = z.object({
  events: z.array(z.unknown()).min(1).max(BATCH_MAX_EVENTS),
});

function channelOf(request: {
  actor: unknown;
  headers: Record<string, string | string[] | undefined>;
}): AnalyticsChannel {
  if (request.actor) return 'admin_assist';
  const authorization = request.headers.authorization;
  const value = Array.isArray(authorization) ? authorization[0] : authorization;
  if (typeof value === 'string' && value.startsWith('Bearer ')) return 'alipay_mini';
  return 'h5';
}

export async function registerAnalyticsRoutes(app: AppFastify, deps: AnalyticsRouteDeps): Promise<void> {
  app.post(
    '/events/batch',
    { schema: { body: bodySchema }, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!request.visitorId && !request.actor) throw new KttError('KTT_1001', '未认证或会话已过期');
      const body = request.body as z.infer<typeof bodySchema>;
      const result = await deps.analytics.ingest.ingest({
        visitorId: request.visitorId,
        channel: channelOf(request),
        events: body.events,
      });
      return reply.send(envelope(request, result));
    },
  );
}
