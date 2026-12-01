/**
 * @ktt/api / plugins/errors —— 统一错误映射（ARCH_SPEC §7.1 / §7.2）
 * 任何未分类异常一律 KTT_9000，不向客户端暴露堆栈。
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import {
  ERROR_MESSAGES,
  errorEnvelopeSchema,
  isKttError,
  type ErrorCode,
} from '@ktt/contracts';
import { requestIdOf } from './request-context.ts';

export function errorBody(code: ErrorCode, message: string, details: Record<string, unknown>, requestId: string) {
  return { error: { code, message, details, requestId } };
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    const body = errorBody('KTT_1003', ERROR_MESSAGES.KTT_1003, { path: request.url }, requestIdOf(request));
    void reply.status(404).send(body);
  });

  app.setErrorHandler((error, request, reply) => {
    const requestId = requestIdOf(request);
    if (isKttError(error)) {
      void reply.status(error.httpStatus).send(errorBody(error.code, error.message, error.details, requestId));
      return;
    }
    if (error instanceof ZodError || (error as { validation?: unknown }).validation) {
      const details = {
        issues: (error as ZodError).issues?.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })) ?? [],
      };
      void reply.status(400).send(errorBody('KTT_1000', ERROR_MESSAGES.KTT_1000, details, requestId));
      return;
    }
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode === 429) {
      void reply.status(429).send(errorBody('KTT_1100', ERROR_MESSAGES.KTT_1100, {}, requestId));
      return;
    }
    request.log.error({ err: error, requestId }, 'unhandled error');
    void reply.status(500).send(errorBody('KTT_9000', ERROR_MESSAGES.KTT_9000, {}, requestId));
  });
}

/** 成功包：{ data, meta: { requestId } }（ARCH_SPEC §7.1）。 */
export function envelope(request: FastifyRequest, data: unknown) {
  return { data, meta: { requestId: requestIdOf(request) } };
}

export const errorEnvelope = errorEnvelopeSchema;
