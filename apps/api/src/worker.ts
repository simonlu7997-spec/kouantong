/**
 * @ktt/api / worker —— 独立后台任务消费者进程入口（ARCH_SPEC §4.1 #15 / §7.7 / 审查 P2-10）
 *
 * 与 API 进程解耦：不监听 HTTP，只消费 job_queue；用于「worker 独立于 API 进程」的部署形态，
 * API 单元以 WORKER_ENABLED=false 运行，二者通过 job_queue 的 FOR UPDATE SKIP LOCKED 协作，
 * 并经 WORKER_HEARTBEAT_FILE 共享消费者心跳（API 就绪探针据此判定健康）。
 *
 * 直接执行（node src/worker.ts）时启动常驻消费循环；被测试 import 时不启动。
 */
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { loadProjectEnv } from '@ktt/config';
import { createDbContext, createRepositories } from '@ktt/db';
import {
  JobWorker,
  JobWorkerRunner,
  WorkerHeartbeat,
  createRetentionCleanupHandler,
  createRideExpiryHandler,
  createDetailLeadRetentionHandler,
  systemClock,
} from '@ktt/jobs';
import { assertStartupPrerequisites } from './bootstrap/startup-checks.ts';
import { createFileRolloutStore, evaluateAndAdvance } from './services/merchant-search-rollout.ts';
import { buildMerchantUseCases } from './bootstrap/merchant.ts';
import { createRideUseCases } from './bootstrap/ride.ts';
import { buildStayUseCases } from './bootstrap/stay.ts';
import { buildCatalogUseCases } from './bootstrap/catalog.ts';
import { buildShoppingUseCases } from './bootstrap/shopping.ts';
import { buildLeadUseCases } from './bootstrap/lead.ts';
import { buildAnalyticsUseCases } from './bootstrap/analytics.ts';
import { buildConversationUseCases } from './bootstrap/conversation.ts';
import { buildCommunicationUseCases } from './bootstrap/communication.ts';
import { buildPaymentUseCases } from './bootstrap/payment.ts';
import { buildMemoryJobUseCases } from './bootstrap/memory-jobs.ts';
import { buildWorkerSchedules, collectJobHandlers } from './bootstrap/job-handlers.ts';
import { createJdUnionOrderSyncHandler } from './services/jd-union-order-sync.ts';

export const WORKER_SERVICE_NAME = 'kouantong-worker';

export function describeWorkerService(): string {
  return WORKER_SERVICE_NAME + ' (独立 job_queue 消费者，无 HTTP 监听)';
}

export async function start(): Promise<void> {
  const env = loadProjectEnv();
  const context = createDbContext({
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    statementTimeoutMs: env.DATABASE_STATEMENT_TIMEOUT_MS,
    idleTimeoutMs: env.DATABASE_IDLE_TIMEOUT_MS,
    applicationName: WORKER_SERVICE_NAME,
  });
  const repositories = createRepositories(context.db);
  // 任务 30 / Memory Gate 3：记忆作业与指标（开关关闭时 handlers 为空且不调度）。
  const memoryJobs = buildMemoryJobUseCases({
    env,
    repositories,
    onSummary: (message, meta) => console.log(JSON.stringify({ memory: meta, msg: message })),
    onRetention: (message, meta) => console.log(JSON.stringify({ memory: meta, msg: message })),
  });

  // 与 API 同源的关键依赖拒绝检查：迁移/pgvector/关键表不满足即拒绝启动。
  const prerequisites = await assertStartupPrerequisites({ pool: context.pool });
  console.log(
    '[kouantong-worker] 启动前置检查通过：迁移 ' + prerequisites.migrationsApplied + ' 个，关键表 ' + prerequisites.tables + ' 张',
  );

  const merchant = buildMerchantUseCases({ env, repositories });
  const stay = buildStayUseCases({ env, repositories });
  const catalog = buildCatalogUseCases({ env, repositories });
  const shopping = buildShoppingUseCases({ env, repositories, catalog });
  const lead = buildLeadUseCases({ env, repositories });
  const analytics = buildAnalyticsUseCases({ repositories, retentionDays: env.ANALYTICS_RETENTION_DAYS });
  // v1.0.20：worker 与 API 共用同一份对话装配，必须同样提供出行用例。
  const ride = createRideUseCases({
    accessTokenSecret: env.ACCESS_TOKEN_SECRET ?? '',
    fieldEncryptionKey: env.FIELD_ENCRYPTION_KEY ?? env.ACCESS_TOKEN_SECRET ?? '',
    phoneHashPepper: env.PHONE_HASH_PEPPER ?? '',
    repositories,
  });
  const conversation = buildConversationUseCases({
    env,
    repositories,
    merchant,
    stay,
    lead,
    catalog,
    shopping,
    ride,
    memoryMetrics: memoryJobs.metrics,
  });
  const communication = buildCommunicationUseCases({ env, conversation });
  const payment = buildPaymentUseCases({ env, repositories, stay, shopping, catalog });

  const retentionCleanup = createRetentionCleanupHandler({
    retention: repositories.retention,
    clock: systemClock,
    conversationRetentionDays: env.CONVERSATION_LOG_RETENTION_DAYS,
    auditRetentionYears: env.AUDIT_RETENTION_YEARS,
    onSweep: (result, at) => console.log(JSON.stringify({ retention: result, at: at.toISOString(), msg: '保留期清理完成' })),
  });

  // v1.0.20：叫车单过期清扫（独立 worker 进程同样必须注册）。
  const rideExpiry = createRideExpiryHandler({
    requests: repositories.rideRequests,
    clock: systemClock,
    onSweep: (expired, at) =>
      console.log(JSON.stringify({ rideExpired: expired, at: at.toISOString(), msg: '叫车单过期清扫完成' })),
  });

  // T18：详情页留资过期清扫（独立 worker 进程同样必须注册）。
  const detailLeadRetention = createDetailLeadRetentionHandler({
    retention: repositories.detailLeadRetention,
    clock: systemClock,
    onSweep: (result, at) =>
      console.log(JSON.stringify({ detailLeadRetention: result, at: at.toISOString(), msg: '留资过期清理完成' })),
  });

  // Phase 4：自动放量评估（仅 auto 模式注册；独立 worker 进程同样必须注册）。
  const merchantSearchRollout =
    env.MERCHANT_SEMANTIC_SEARCH_ROLLOUT === 'auto'
      ? async (): Promise<void> => {
          const store = createFileRolloutStore(env.MERCHANT_SEARCH_ROLLOUT_STATE_FILE);
          const result = await evaluateAndAdvance({
            summarize: (from, to) => repositories.merchantSearchShadow.summarize(from, to),
            store,
            env,
            now: new Date(),
          });
          console.log(
            JSON.stringify({
              merchantSearchRollout: {
                action: result.decision.action,
                permille: result.decision.permille,
                reason: result.decision.reason,
                metrics: result.metrics,
                window: result.window,
              },
              msg: '商户语义检索放量评估',
            }),
          );
        }
      : undefined;

  /**
   * 京东联盟订单行每日补拉：只有 JD provider=real 且 Key/Secret 都存在时才注册；
   * 否则不产生调度，也不伪造「已同步」。
   */
  const jdUnionCredentials =
    env.MARKETPLACE_JD_PROVIDER === 'real' &&
    env.MARKETPLACE_JD_APP_KEY &&
    env.MARKETPLACE_JD_APP_SECRET
      ? {
          gatewayUrl: 'https://api.jd.com/routerjson',
          appKey: env.MARKETPLACE_JD_APP_KEY,
          appSecret: env.MARKETPLACE_JD_APP_SECRET,
        }
      : null;
  const jdUnionOrderSync = jdUnionCredentials
    ? createJdUnionOrderSyncHandler({
        repository: repositories.jdUnionOrders,
        credentials: jdUnionCredentials,
        logger: {
          info: (obj, msg) => console.log(JSON.stringify({ ...(obj as object), msg })),
          error: (obj, msg) => console.error(JSON.stringify({ ...(obj as object), msg })),
        },
      })
    : undefined;

  const heartbeat = new WorkerHeartbeat({
    staleMs: env.WORKER_HEARTBEAT_STALE_MS,
    ...(env.WORKER_HEARTBEAT_FILE ? { filePath: env.WORKER_HEARTBEAT_FILE, workerId: WORKER_SERVICE_NAME } : {}),
  });
  const worker = new JobWorker({
    queue: repositories.jobs,
    workerId: WORKER_SERVICE_NAME + '-' + process.pid + '-' + randomUUID().slice(0, 8),
    handlers: collectJobHandlers({
      stay,
      payment,
      analytics,
      catalog,
      communication,
      retentionCleanup,
      rideExpiry,
      detailLeadRetention,
      ...(merchantSearchRollout ? { merchantSearchRollout } : {}),
      memory: memoryJobs.handlers,
      ...(jdUnionOrderSync ? { jdUnionOrderSync } : {}),
    }),
    clock: systemClock,
    onError: (job, error) =>
      console.error(JSON.stringify({ jobId: job.id, jobType: job.jobType, err: String(error), msg: '后台任务 handler 失败' })),
  });
  const runner = new JobWorkerRunner({
    worker,
    heartbeat,
    pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
    batchSize: env.WORKER_BATCH_SIZE,
    concurrency: env.WORKER_CONCURRENCY,
    maxBackoffMs: env.WORKER_MAX_BACKOFF_MS,
    schedules: buildWorkerSchedules(env, {
      audioCleanupJobType: communication.audioCleanup.jobType,
      jdUnionOrderSyncEnabled: Boolean(jdUnionOrderSync),
    }),
    onError: (error) => console.error(JSON.stringify({ err: String(error), msg: '消费者领取/执行失败（退避重试）' })),
    onTick: (summary) => {
      if (summary.claimed > 0) console.log(JSON.stringify({ ...summary, msg: '消费者完成一轮处理' }));
    },
  });

  runner.start();
  console.log(
    JSON.stringify({
      service: WORKER_SERVICE_NAME,
      heartbeatFile: env.WORKER_HEARTBEAT_FILE ?? null,
      schedules: buildWorkerSchedules(env, { audioCleanupJobType: communication.audioCleanup.jobType }).map((entry) => entry.jobType),
      msg: '后台任务消费者已启动（独立进程）',
    }),
  );

  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    console.log(JSON.stringify({ signal, msg: 'worker shutting down' }));
    void (async () => {
      try {
        await runner.stop();
      } catch (error) {
        console.error(JSON.stringify({ err: String(error), msg: '消费者停机失败' }));
      }
      await context.close();
      process.exit(0);
    })();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  start().catch((error: unknown) => {
    console.error('worker 启动失败：', error);
    process.exitCode = 1;
  });
}
