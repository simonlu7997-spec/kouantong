/**
 * @ktt/api —— Fastify 服务入口（ARCH_SPEC §4.1 #4 / §7）
 * 直接执行（node src/index.ts）时启动监听；被测试 import 时不启动。
 */
import { pathToFileURL } from 'node:url';
import { loadProjectEnv, type Env } from '@ktt/config';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '@ktt/db';
import { buildIdentityUseCases, type IdentityUseCases } from './bootstrap/identity.ts';
import { buildMerchantUseCases, type MerchantUseCases } from './bootstrap/merchant.ts';
import { buildStayUseCases, type StayUseCases } from './bootstrap/stay.ts';
import { buildServer } from './bootstrap/server.ts';
import { assertStartupPrerequisites } from './bootstrap/startup-checks.ts';

export const API_SERVICE_NAME = 'kouantong-api';
export const API_DEFAULT_PORT = 3100;

export function describeService(): string {
  return API_SERVICE_NAME + ' (Fastify 5, listen port ' + API_DEFAULT_PORT + ')';
}

export interface ApiRuntime {
  env: Env;
  context: DbContext;
  repositories: Repositories;
  identity: IdentityUseCases;
  merchant: MerchantUseCases;
  stay: StayUseCases;
}

/** 依据环境变量装配运行时依赖（API 与集成测试共用）。 */
export function createRuntime(env: Env = loadProjectEnv()): ApiRuntime {
  const context = createDbContext({
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    statementTimeoutMs: env.DATABASE_STATEMENT_TIMEOUT_MS,
    idleTimeoutMs: env.DATABASE_IDLE_TIMEOUT_MS,
    applicationName: API_SERVICE_NAME,
  });
  const repositories = createRepositories(context.db);
  const identity = buildIdentityUseCases({ env, repositories });
  const merchant = buildMerchantUseCases({ env, repositories });
  const stay = buildStayUseCases({ env, repositories });
  return { env, context, repositories, identity, merchant, stay };
}

export async function start(): Promise<void> {
  const runtime = createRuntime();

  // 审查 P1-13 / ARCH_SPEC §2.3：关键依赖（迁移版本、pgvector、关键表）在对外监听前严格校验，
  // 任一失败即抛错拒绝服务（由下方 entry 捕获后 exitCode=1），绝不带病启动。
  const prerequisites = await assertStartupPrerequisites({ pool: runtime.context.pool });
  console.log(
    '[kouantong-api] 启动前置检查通过：迁移 ' +
      prerequisites.migrationsApplied +
      ' 个，扩展 [' +
      prerequisites.extensions.join(', ') +
      ']，关键表 ' +
      prerequisites.tables +
      ' 张',
  );

  const app = await buildServer({
    env: runtime.env,
    context: runtime.context,
    identity: runtime.identity,
    merchant: runtime.merchant,
    stay: runtime.stay,
    idempotency: runtime.repositories.idempotency,
  });
  const port = runtime.env.API_PORT;
  const host = runtime.env.API_HOST;
  await app.listen({ port, host });
  app.log.info({ service: API_SERVICE_NAME, port, host }, 'kouantong api listening');

  // 常驻后台任务消费者：API 进程内启动（不新增独立服务/进程）。
  if (runtime.env.WORKER_ENABLED) {
    app.kttWorker?.runner.start();
    app.log.info(
      {
        pollIntervalMs: runtime.env.WORKER_POLL_INTERVAL_MS,
        batchSize: runtime.env.WORKER_BATCH_SIZE,
        concurrency: runtime.env.WORKER_CONCURRENCY,
        heartbeatStaleMs: runtime.env.WORKER_HEARTBEAT_STALE_MS,
      },
      '后台任务消费者已启动',
    );
  } else {
    app.log.warn('WORKER_ENABLED=false：后台任务消费者未启动，就绪探针将报告不健康');
  }

  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    void (async () => {
      try {
        // 先停消费者：停止领取并等待在处理中的任务收尾，再关闭连接。
        await app.kttWorker?.runner.stop();
      } catch (error) {
        app.log.error({ err: error }, '后台任务消费者停机失败');
      }
      await app.close();
      process.exit(0);
    })();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  start().catch((error: unknown) => {
    console.error('api 启动失败：', error);
    process.exitCode = 1;
  });
}
