/**
 * @ktt/api / routes/webhooks —— 支付宝异步通知（ARCH_SPEC §7.6）
 *
 * 原始报文以 Buffer 形式保留：验签必须基于“原始字节”而非反序列化后的对象。
 * 成功返回支付宝规定的 "success" 纯文本；验签失败 KTT_2502、金额/商户不匹配 KTT_2503。
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { KttError } from '@ktt/contracts';
import type { AppFastify } from '../bootstrap/types.ts';
import type { PaymentUseCases } from '../bootstrap/payment.ts';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export interface WebhookRouteDeps {
  payment: PaymentUseCases;
}

function normalizeHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of Object.keys(headers)) {
    const value = headers[key];
    if (value === undefined) continue;
    result[key] = Array.isArray(value) ? (value[0] ?? '') : value;
  }
  return result;
}

export function registerRawBodyParsers(app: AppFastify): void {
  // 支付宝异步通知为 application/x-www-form-urlencoded；Fastify 默认无该解析器，此处补齐并保留原始字节。
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'buffer' }, (request, body, done) => {
    request.rawBody = body as Buffer;
    try {
      const params = new URLSearchParams((body as Buffer).toString('utf8'));
      const parsed: Record<string, string> = {};
      for (const [key, value] of params.entries()) parsed[key] = value;
      done(null, parsed);
    } catch (error) {
      done(error as Error, undefined);
    }
  });

  // P1-12：JSON 通知同样保留“原始字节”。验签必须基于原文，禁止用 JSON.stringify 重建（键顺序/空白会改变字节）。
  // Fastify 自带 application/json 解析器，需先移除再替换为保留原始 Buffer 的版本。
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (request, body, done) => {
    request.rawBody = body as Buffer;
    try {
      done(null, JSON.parse((body as Buffer).toString('utf8')) as unknown);
    } catch (error) {
      done(error as Error, undefined);
    }
  });
}

export async function registerWebhookRoutes(app: AppFastify, deps: WebhookRouteDeps): Promise<void> {
  const handle = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
    const rawBody = request.rawBody;
    if (!rawBody) {
      // 无原始字节时不得用重建报文验签（可能放行篡改），一律拒绝。
      throw new KttError('KTT_2502', '支付回调验签失败', { reason: 'raw_body_unavailable' });
    }
    const result = await deps.payment.payments.handleNotification({
      rawBody,
      headers: normalizeHeaders(request.headers),
    });
    request.log.info({ outcome: result.outcome, paymentNo: result.paymentNo }, 'alipay notification handled');
    return reply.type('text/plain; charset=utf-8').send('success');
  };

  app.post('/webhooks/alipay/payment', handle);
  app.post('/webhooks/alipay/refund', handle);
}
