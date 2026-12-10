/**
 * @ktt/api / bootstrap/server —— Fastify 装配（ARCH_SPEC §3 / §7.1 / §7.6）
 * 传输层只做校验、映射与日志；业务规则位于 packages/domain-*。
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import websocket from '@fastify/websocket';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Env } from '@ktt/config';
import { decryptField } from '@ktt/domain-identity';
import { createRepositories, type DbContext, type KyselyIdempotencyRepository } from '@ktt/db';
import {
  JobWorker,
  JobWorkerRunner,
  WorkerHeartbeat,
  createRetentionCleanupHandler,
  createDetailLeadRetentionHandler,
  readWorkerHeartbeatFile,
  systemClock,
  type JobHandler,
  type WorkerHealthSnapshot,
} from '@ktt/jobs';
import { registerErrorHandler } from '../plugins/errors.ts';
import { registerAuthContext } from '../plugins/auth.ts';
import { registerRateLimit, registerRequestContext } from '../plugins/request-context.ts';
import { AdviceCache } from '../services/advice/cache.ts';
import { DeepSeekAdviceComposer } from '../services/advice/composer.ts';
import { createAdvicePersonalizer, type AdvicePersonalizerOptions } from '../services/advice/personalize.ts';
import {
  createFileRolloutStore,
  createPermilleResolver,
  evaluateAndAdvance,
} from '../services/merchant-search-rollout.ts';
import type { AdviceFactPack } from '../services/advice/types.ts';
import { inAdviceRollout } from '../services/advice/bucket.ts';

/** FIELD_ENCRYPTION_KEY 缺失时启动即失败，避免运行期静默降级或落明文。 */
function fieldEncryptionKeyOf(env: Env): string {
  const key = env.FIELD_ENCRYPTION_KEY;
  if (!key || key.length < 32) {
    throw new Error('FIELD_ENCRYPTION_KEY 未配置或长度不足 32 字符');
  }
  return key;
}
import { registerRoutes } from '../routes/index.ts';
import type { AppFastify } from './types.ts';
import { resolveSecret, type IdentityUseCases } from './identity.ts';
import { buildMerchantUseCases, type MerchantUseCases } from './merchant.ts';
import { buildPromotionUseCases, type PromotionUseCases } from './promotion.ts';
import { buildStayUseCases, type StayUseCases } from './stay.ts';
import { buildPaymentUseCases, type PaymentUseCases } from './payment.ts';
import { buildCatalogUseCases, type CatalogUseCases } from './catalog.ts';
import { buildShoppingUseCases, type ShoppingUseCases } from './shopping.ts';
import { buildLeadUseCases, type LeadUseCases } from './lead.ts';
import { buildAnalyticsUseCases, type AnalyticsUseCases } from './analytics.ts';
import { buildConversationUseCases, type ConversationUseCases } from './conversation.ts';
import { buildCommunicationUseCases, type CommunicationUseCases } from './communication.ts';
import { buildMemoryUseCases, type MemoryUseCases } from './memory.ts';
import { createRideUseCases } from './ride.ts';
import { buildMemoryJobUseCases } from './memory-jobs.ts';
import { createRideExpiryHandler } from '@ktt/jobs';
import { registerRawBodyParsers } from '../routes/webhooks.ts';
import { buildWorkerSchedules, collectJobHandlers } from './job-handlers.ts';
import { createJdUnionOrderSyncHandler } from '../services/jd-union-order-sync.ts';

export interface ServerDeps {
  env: Env;
  context: DbContext;
  identity: IdentityUseCases;
  merchant?: MerchantUseCases;
  promotion?: PromotionUseCases;
  stay?: StayUseCases;
  payment?: PaymentUseCases;
  catalog?: CatalogUseCases;
  shopping?: ShoppingUseCases;
  lead?: LeadUseCases;
  analytics?: AnalyticsUseCases;
  conversation?: ConversationUseCases;
  communication?: CommunicationUseCases;
  memory?: MemoryUseCases;
  idempotency?: KyselyIdempotencyRepository;
  /** 注入消费者心跳（测试用）；默认按 WORKER_HEARTBEAT_STALE_MS 新建。 */
  workerHeartbeat?: WorkerHeartbeat;
  startedAt?: Date;
}

export function buildLoggerOptions(env: Env) {
  return {
    level: env.LOG_LEVEL,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        'req.body.password',
        'req.body.totpCode',
        'req.body.contactPhone',
        '*.password',
        '*.passwordHash',
        '*.accessToken',
        '*.refreshToken',
      ],
      censor: '[redacted]',
    },
  };
}

export async function buildServer(deps: ServerDeps): Promise<AppFastify> {
  const app = Fastify({
    logger: buildLoggerOptions(deps.env),
    requestTimeout: deps.env.REQUEST_TIMEOUT_MS,
    disableRequestLogging: false,
    genReqId: () => randomUUID(),
    // 只信任显式声明的代理 hop（默认 loopback）：使 request.ip 解析为 XFF 链中
    // 最后一个不可信跳的真实客户端地址；绝不用 true，否则直连客户端可伪造 XFF（审查 P1-11）。
    trustProxy: deps.env.TRUST_PROXY,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // 兜底：未知 content-type 不再一律 415。
  // 空 body 视为「无 body」直接放行（取消叫车、联系乘客等无参写操作会走到这里）；
  // 有 body 的未知类型仍交给路由的 zod 校验裁决，不在此处静默接受。
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body.length === 0 ? undefined : body);
  });

  // 无 body 的写操作不应因 content-type 被判 415：
  // 部分浏览器/中间层会给空请求带上非 JSON 类型（text/plain 等），
  // 取消叫车这类「无入参 POST」会因此直接失败。仅当 content-length 为 0/缺失时忽略类型；
  // 带 body 的请求仍然按既有 JSON 解析规则处理，不放宽校验。
  app.addHook('preParsing', async (request, _reply, payload) => {
    const length = request.headers['content-length'];
    if ((length === undefined || length === '0') && request.headers['content-type'] !== undefined) {
      delete request.headers['content-type'];
    }
    return payload;
  });

  const repositories = createRepositories(deps.context.db);
  // 任务 30 / Memory Gate 3：记忆作业与指标（开关关闭时 handlers 为空）。
  const memoryJobs = buildMemoryJobUseCases({
    env: deps.env,
    repositories,
    onSummary: (message, meta) => app.log.info({ memory: meta }, message),
    onRetention: (message, meta) => app.log.info({ memory: meta }, message),
  });
  const merchant = deps.merchant ?? buildMerchantUseCases({ env: deps.env, repositories });
  const promotion = deps.promotion ?? buildPromotionUseCases({ repositories });
  const stay = deps.stay ?? buildStayUseCases({ env: deps.env, repositories });
  const catalog = deps.catalog ?? buildCatalogUseCases({ env: deps.env, repositories });
  const shopping = deps.shopping ?? buildShoppingUseCases({ env: deps.env, repositories, catalog });
  const lead = deps.lead ?? buildLeadUseCases({ env: deps.env, repositories });
  const analytics = deps.analytics ?? buildAnalyticsUseCases({ repositories, retentionDays: deps.env.ANALYTICS_RETENTION_DAYS });
  // v1.0.20：出行用例需先于对话编排构造，供对话工具（发起/取消/查询叫车单）复用。
  const ride = createRideUseCases({
    accessTokenSecret: deps.identity.accessTokenSecret,
    fieldEncryptionKey: deps.env.FIELD_ENCRYPTION_KEY ?? deps.identity.accessTokenSecret,
    // P1-4：手机号查询哈希 pepper（生产缺失时启动检查已拦截）。
    phoneHashPepper: resolveSecret(deps.env, deps.env.PHONE_HASH_PEPPER, 'PHONE_HASH_PEPPER'),
    repositories,
  });
  // ── Phase 4 自动放量：状态文件 + 分桶解析器 ─────────────────────────
  // 手动模式固定 1000（全量）；auto 模式按状态文件里的档位做稳定分桶。
  const merchantSearchRolloutStore = createFileRolloutStore(
    deps.env.MERCHANT_SEARCH_ROLLOUT_STATE_FILE,
  );
  const semanticSearchPermille =
    deps.env.MERCHANT_SEMANTIC_SEARCH_ROLLOUT === 'auto'
      ? createPermilleResolver(merchantSearchRolloutStore)
      : () => 1000;

  const conversation =
    deps.conversation ??
    buildConversationUseCases({
      env: deps.env,
      repositories,
      merchant,
      stay,
      lead,
      catalog,
      shopping,
      ride,
      semanticSearchPermille,
      memoryMetrics: memoryJobs.metrics,
      onShadowDecision: (record) => {
        app.log.info({ xiaoerShadow: record }, 'xiaoer 策略影子决策');
        // §7.6：落一条脱敏埋点用于聚合看板；失败只警告，绝不影响主流程。
        void repositories.analyticsEvents
          .insertBatch([
            {
              eventId: randomUUID(),
              visitorId: null,
              sessionId: record.conversationId,
              eventName: 'xiaoer_shadow_decision',
              channel: 'h5',
              locale: record.locale as 'zh-CN' | 'ru-RU' | 'kk-KZ',
              merchantId: null,
              businessOrderId: null,
              properties: { ...record },
              occurredAt: new Date(),
            },
          ])
          .catch((error) => app.log.warn({ err: error }, 'xiaoer 影子决策落库失败'));
      },
      onShadowMerchantSearch: (record) => {
        // Phase 4：脱敏差异日志（不含原文/商户名/价格/坐标）。
        app.log.info({ merchantSearchShadow: record }, '商户语义检索影子差异');
        void repositories.analyticsEvents
          .insertBatch([
            {
              eventId: randomUUID(),
              visitorId: null,
              sessionId: record.conversationId,
              eventName: 'merchant_search_shadow',
              channel: 'h5',
              locale: record.locale,
              merchantId: null,
              businessOrderId: null,
              properties: { ...record },
              occurredAt: new Date(),
            },
          ])
          .catch((error) => app.log.warn({ err: error }, '商户语义检索影子落库失败'));
      },
    });
  const communication =
    deps.communication ?? buildCommunicationUseCases({ env: deps.env, conversation });
  const payment =
    deps.payment ?? buildPaymentUseCases({ env: deps.env, repositories, stay, shopping, catalog });
  const memory = deps.memory ?? buildMemoryUseCases({ repositories });
  const idempotency = deps.idempotency ?? repositories.idempotency;

  // 统一后台任务消费者：合并各领域注册的 handler，在 API 进程内以常驻循环消费 job_queue。
  // 领取为 FOR UPDATE SKIP LOCKED，多循环/多进程不会重复消费同一任务。
  // 心跳（审查 P2-10）：配置 WORKER_HEARTBEAT_FILE 时同时落盘，供独立 worker / 跨进程探针共用。
  const heartbeat =
    deps.workerHeartbeat ??
    new WorkerHeartbeat({
      staleMs: deps.env.WORKER_HEARTBEAT_STALE_MS,
      ...(deps.env.WORKER_HEARTBEAT_FILE
        ? { filePath: deps.env.WORKER_HEARTBEAT_FILE, workerId: 'ktt-api-worker' }
        : {}),
    });
  // 就绪探针的心跳来源：注入的探针 > 跨进程心跳文件 > 进程内心跳。
  const workerHealth: () => WorkerHealthSnapshot = deps.workerHeartbeat
    ? () => deps.workerHeartbeat!.read()
    : deps.env.WORKER_HEARTBEAT_FILE
      ? () => readWorkerHeartbeatFile(deps.env.WORKER_HEARTBEAT_FILE!, deps.env.WORKER_HEARTBEAT_STALE_MS)
      : () => heartbeat.read();
  // P2-7：保留期批量清理（幂等）；删除计数写入日志以便审计。
  const retentionCleanup = createRetentionCleanupHandler({
    retention: repositories.retention,
    clock: systemClock,
    conversationRetentionDays: deps.env.CONVERSATION_LOG_RETENTION_DAYS,
    auditRetentionYears: deps.env.AUDIT_RETENTION_YEARS,
    onSweep: (result, at) =>
      app.log.info({ retention: result, at: at.toISOString() }, '保留期清理完成'),
  });
  // v1.0.20：叫车单 12 分钟过期清扫；过期即置 expired 并清空精确位置。
  const rideExpiry = createRideExpiryHandler({
    requests: repositories.rideRequests,
    clock: systemClock,
    onSweep: (expired, at) =>
      app.log.info({ rideExpired: expired, at: at.toISOString() }, '叫车单过期清扫完成'),
  });
  // T18：详情页留资 7 天有效期清扫；置 expired 并清空联系方式密文。
  const detailLeadRetention = createDetailLeadRetentionHandler({
    retention: repositories.detailLeadRetention,
    clock: systemClock,
    onSweep: (result, at) =>
      app.log.info({ detailLeadRetention: result, at: at.toISOString() }, '留资过期清理完成'),
  });
  // Phase 4：自动放量评估 handler（仅 auto 模式注册，其余情况零调度）。
  const merchantSearchRollout =
    deps.env.MERCHANT_SEMANTIC_SEARCH_ROLLOUT === 'auto'
      ? async (): Promise<void> => {
          const result = await evaluateAndAdvance({
            summarize: (from, to) => repositories.merchantSearchShadow.summarize(from, to),
            store: merchantSearchRolloutStore,
            env: deps.env,
            now: new Date(),
          });
          app.log.info(
            {
              merchantSearchRollout: {
                action: result.decision.action,
                permille: result.decision.permille,
                reason: result.decision.reason,
                metrics: result.metrics,
                window: result.window,
              },
            },
            '商户语义检索放量评估',
          );
        }
      : undefined;

  /**
   * 京东联盟订单行同步凭据：只有 JD provider=real 且 Key/Secret 都存在时才启用；
   * 否则后台「返点对账」端点显式报错、每日任务不注册，不伪造已接通。
   */
  const jdUnionCredentials =
    deps.env.MARKETPLACE_JD_PROVIDER === 'real' &&
    deps.env.MARKETPLACE_JD_APP_KEY &&
    deps.env.MARKETPLACE_JD_APP_SECRET
      ? {
          gatewayUrl: 'https://api.jd.com/routerjson',
          appKey: deps.env.MARKETPLACE_JD_APP_KEY,
          appSecret: deps.env.MARKETPLACE_JD_APP_SECRET,
        }
      : null;
  const jdUnionOrderSync = jdUnionCredentials
    ? createJdUnionOrderSyncHandler({
        repository: repositories.jdUnionOrders,
        credentials: jdUnionCredentials,
        logger: {
          info: (obj: unknown, msg?: string) => app.log.info(obj, msg),
          error: (obj: unknown, msg?: string) => app.log.error(obj, msg),
        },
      })
    : undefined;

  const handlers: Record<string, JobHandler> = collectJobHandlers({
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
  });
  const worker = new JobWorker({
    queue: repositories.jobs,
    workerId: 'ktt-api-worker-' + process.pid + '-' + randomUUID().slice(0, 8),
    handlers,
    clock: systemClock,
    onError: (job, error) =>
      app.log.error({ err: error, jobId: job.id, jobType: job.jobType }, '按业务后台任务 handler 失败'),
  });
  const runner = new JobWorkerRunner({
    worker,
    heartbeat,
    pollIntervalMs: deps.env.WORKER_POLL_INTERVAL_MS,
    batchSize: deps.env.WORKER_BATCH_SIZE,
    concurrency: deps.env.WORKER_CONCURRENCY,
    maxBackoffMs: deps.env.WORKER_MAX_BACKOFF_MS,
    schedules: buildWorkerSchedules(deps.env, {
      audioCleanupJobType: communication.audioCleanup.jobType,
      jdUnionOrderSyncEnabled: Boolean(jdUnionOrderSync),
    }),
    onError: (error) => app.log.error({ err: error }, '后台任务消费者领取/执行失败（退避重试）'),
    onTick: (summary) => {
      if (summary.claimed > 0) app.log.info({ ...summary }, '后台任务消费者完成一轮处理');
    },
  });
  app.kttWorker = { runner, heartbeat };

  await app.register(multipart, {
    limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 10 },
  });

  // 实时语音 WebSocket（§7.9）：升级由 @fastify/websocket 处理，鉴权在路由 onRequest 钩子内完成。
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  registerRawBodyParsers(app);

  registerRequestContext(app);
  registerErrorHandler(app);
  registerAuthContext(app, {
    accessTokenSecret: deps.identity.accessTokenSecret,
    visitorCookieSecret: deps.identity.visitorCookieSecret,
    cookieSecure: deps.env.API_PUBLIC_BASE_URL.startsWith('https://'),
    staffUsers: repositories.staffUsers,
  });

  await registerRateLimit(app, {
    max: deps.env.RATE_LIMIT_MAX,
    windowMs: deps.env.RATE_LIMIT_WINDOW_MS,
    // P1-9：NODE_ENV 仅用于识别"测试进程"，生产语义一律以 KTT_ENV 为准；
    // 两者是否一致由配置校验强制（不一致直接启动失败）。
    enabled: deps.env.NODE_ENV !== 'test' || process.env.KTT_RATE_LIMIT === 'on',
  });

  const startedAt = deps.startedAt ?? new Date();

  // 详情页建议个性化：开关默认 off → 编译期不走模型，直接规则模板；
  // 打开后单次硬超时（ADVICE_LLM_TIMEOUT_MS），失败/非法输出一律降级。
  const adviceCache = new AdviceCache({ ttlMs: 60_000 });
  const adviceComposer =
    deps.env.ADVICE_PERSONALIZE_MODE === 'off' || !deps.env.DEEPSEEK_API_KEY
      ? null
      : new DeepSeekAdviceComposer({
          baseUrl: deps.env.DEEPSEEK_BASE_URL,
          apiKey: deps.env.DEEPSEEK_API_KEY,
          model: deps.env.DEEPSEEK_CHAT_MODEL,
          timeoutMs: deps.env.ADVICE_LLM_TIMEOUT_MS,
        });
  const adviceOptions: Omit<AdvicePersonalizerOptions, 'mode'> = {
    cache: adviceCache,
    composer: adviceComposer,
    timeoutMs: deps.env.ADVICE_LLM_TIMEOUT_MS,
    // 只记录分类与耗时，不记录 prompt / 原始响应 / 访客标识。
    onEvent: (event) => app.log.info({ advice: event }, 'advice.personalize'),
    // 仅本地核对用：ADVICE_SHADOW_CAPTURE=1 时把 shadow 原文写入 /tmp（不含访客标识）。
    ...(deps.env.ADVICE_SHADOW_CAPTURE === '1'
      ? {
          captureShadowText: (pack: AdviceFactPack, text: string) => {
            try {
              appendFileSync(
                '/tmp/advice-shadow-capture.jsonl',
                JSON.stringify({ at: new Date().toISOString(), target: pack.target.type, locale: pack.locale, text }) + '\n',
              );
            } catch {
              // 采样失败不影响请求
            }
          },
        }
      : {}),
  };
  const adviceOff = createAdvicePersonalizer({ ...adviceOptions, mode: 'off' });
  const adviceShadow = createAdvicePersonalizer({ ...adviceOptions, mode: 'shadow' });
  const adviceOn = createAdvicePersonalizer({ ...adviceOptions, mode: 'on' });
  /**
   * 灰度：全局开关为 off 时一律规则；on 时全量模型；
   * shadow 时按访客稳定分桶（ADVICE_PERSONALIZE_ROLLOUT_PERMILLE）决定是否返回模型文案。
   */
  const advicePersonalizeFor = (visitorId: string, targetType: 'hotel' | 'merchant' | 'product') => {
    if (deps.env.ADVICE_PERSONALIZE_MODE === 'off') return adviceOff;
    if (deps.env.ADVICE_PERSONALIZE_MODE === 'on') return adviceOn;
    return inAdviceRollout(visitorId, targetType, deps.env.ADVICE_PERSONALIZE_ROLLOUT_PERMILLE)
      ? adviceOn
      : adviceShadow;
  };

  await registerRoutes(app, {
    health: {
      context: deps.context,
      metricsEnabled: deps.env.METRICS_ENABLED,
      metricsToken: deps.env.METRICS_TOKEN,
      workerHealth,
      startedAt,
    },
    auth: {
      identity: deps.identity,
      cookieSecure: deps.env.API_PUBLIC_BASE_URL.startsWith('https://'),
      visitorCookieSecret: deps.identity.visitorCookieSecret,
      memory,
    },
    merchant: { merchant, idempotency, repositories },
    admin: {
      merchant,
      promotion,
      idempotency,
      stay,
      shopping,
      catalog,
      repositories,
      translator: catalog.translator,
      jdUnion: jdUnionCredentials,
    },
    publicCatalog: { merchant, promotion, stay, repositories },
    hotels: { merchant, stay, repositories },
    merchantHotel: { stay, idempotency, repositories },
    merchantHotelOrders: { stay, idempotency },
    hotelOrders: { stay, idempotency, payment, merchants: repositories.merchants },
    shopping: { shopping, idempotency, payment, repositories, fieldEncryptionKey: fieldEncryptionKeyOf(deps.env) },
    merchantShopping: { shopping, lead, idempotency, repositories },
    leads: { lead, idempotency, repositories, fieldEncryptionKey: fieldEncryptionKeyOf(deps.env) },
    analytics: { analytics },
    conversation: { conversation, communication, repositories, idempotency },
    voice: { communication },
    speechGateway: { gateway: communication.realtime },
    webhooks: { payment },
    memory: { memory, idempotency, hashIp: (ip: string) => deps.identity.hashIp(ip) },
    ride: { ride, idempotency },
    home: { repositories },
    orders: { repositories },
    me: {
      repositories,
      contacts: {
        reveal: (ciphertext: Buffer) => decryptField(ciphertext, deps.env.FIELD_ENCRYPTION_KEY ?? ''),
      },
    },
    advice: { repositories, stay, personalize: advicePersonalizeFor },
  });

  app.addHook('onClose', async () => {
    await deps.context.close();
  });

  return app;
}
