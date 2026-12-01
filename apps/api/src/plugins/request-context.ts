/**
 * @ktt/api / plugins/request-context —— 请求 ID、结构化日志与限流（ARCH_SPEC §7.6 / §2.4）
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { KttError } from '@ktt/contracts';

const REQUEST_ID_HEADER = 'x-request-id';
const REQUEST_ID_PATTERN = /^[0-9a-fA-F-]{8,64}$/;

declare module 'fastify' {
  interface FastifyRequest {
    requestId: string;
  }
}

/** 读取或生成请求 ID；同时回写响应头，便于跨日志关联。 */
export function requestIdOf(request: FastifyRequest): string {
  return request.requestId;
}

export function registerRequestContext(app: FastifyInstance): void {
  app.decorateRequest('requestId', '');
  app.addHook('onRequest', async (request, reply) => {
    const incoming = request.headers[REQUEST_ID_HEADER];
    const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
    request.requestId = candidate && REQUEST_ID_PATTERN.test(candidate) ? candidate : randomUUID();
    void reply.header(REQUEST_ID_HEADER, request.requestId);
    // 记录由 trustProxy 解析出的真实客户端 IP 与协议，便于反向代理下的限流/审计取证（审查 P1-11）。
    request.log.info(
      { requestId: request.requestId, clientIp: clientIpOf(request), protocol: request.protocol },
      '客户端地址解析',
    );
  });
}

/**
 * 解析后的真实客户端 IP（审查 P1-11）：由 Fastify trustProxy 白名单决定 X-Forwarded-For
 * 的可信范围；不可信来源的 XFF 会被忽略，回退为直连对端地址，所以限流键天然按真实客户端隔离。
 */
export function clientIpOf(request: FastifyRequest): string {
  return request.ip;
}

export interface RateLimitOptions {
  max: number;
  windowMs: number;
  enabled: boolean;
}

export async function registerRateLimit(app: FastifyInstance, options: RateLimitOptions): Promise<void> {
  if (!options.enabled) return;
  await app.register(rateLimit, {
    global: true,
    max: options.max,
    timeWindow: options.windowMs,
    hook: 'onRequest',
    // 使用 trustProxy 解析后的真实客户端 IP 作为限流键（审查 P1-11）：
    // 不同公网客户端各自独立计数桶，伪造 XFF 不会串桶或绕过。
    keyGenerator: (request: FastifyRequest) => clientIpOf(request),
    // 必须抛出带 httpStatus 的 KttError：@fastify/rate-limit 直接 throw 该返回值，
    // 若返回普通对象会丢失 429 语义被统一错误处理器降级成 500（审查 P1-11 回归）。
    errorResponseBuilder: () =>
      new KttError('KTT_1100', '请求过于频繁，请稍后再试', {
        limit: options.max,
        windowMs: options.windowMs,
      }),
  });
}

export type { KttError };
