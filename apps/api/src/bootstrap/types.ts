/**
 * @ktt/api / bootstrap/types —— 带 Zod 类型提供者的 Fastify 实例类型。
 * 路由 schema 使用 zod 的 query/params/body 键，需要 ZodTypeProvider 才能被 TS 识别。
 */
import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { JobWorkerRunner, WorkerHeartbeat } from '@ktt/jobs';

export type AppFastify = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  ZodTypeProvider
>;

/** API 进程内后台任务消费者句柄（由 buildServer 装配，start() 启动、关闭时优雅停机）。 */
export interface WorkerHandle {
  runner: JobWorkerRunner;
  heartbeat: WorkerHeartbeat;
}

declare module 'fastify' {
  interface FastifyInstance {
    kttWorker?: WorkerHandle;
  }
}
