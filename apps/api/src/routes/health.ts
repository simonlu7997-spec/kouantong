/**
 * @ktt/api / routes/health —— 健康检查与指标（ARCH_SPEC §7.6）
 * /health/live 不检查外部依赖；/health/ready 任一关键项失败即 503。
 *
 * worker 检查以消费者心跳为准：只有“最近一次成功 tick”在新鲜窗口内才为 ok；
 * 从未 tick（unknown）或心跳过期/已停止（down）都返回 503，不得冒充可用。
 */
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { API_BASE_PATH } from '@ktt/contracts';
import type { WorkerHealthSnapshot } from '@ktt/jobs';
import { migrationStatus, migrationsDir, type DbContext } from '@ktt/db';
import { envelope } from '../plugins/errors.ts';

export interface HealthDeps {
  context: DbContext;
  metricsEnabled: boolean;
  /** /metrics 独立访问令牌；设置后仅接受 Bearer token（P2-1）。 */
  metricsToken?: string;
  /** 读取当前后台任务消费者心跳（真实运行状态的唯一数据源）。 */
  workerHealth: () => WorkerHealthSnapshot;
  startedAt: Date;
}

/** 仅在这些本机地址上、且未配置 METRICS_TOKEN 时才放行 /metrics（P2-1）。 */
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** 常量时间字符串比较，避免按字符泄露 token。 */
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * /metrics 授权规则（P2-1）：
 * - 配置了 METRICS_TOKEN：必须携带匹配的 `Authorization: Bearer <token>`；
 *   （反向代理下所有请求源都是 loopback，因此 token 优先于来源判断）
 * - 未配置 token：仅放行 loopback 直连（直连本机抓取）；
 * - 其余一律拒绝。使用 socket.remoteAddress 而非 request.ip，避免 X-Forwarded-For 伪造。
 */
export function isMetricsAuthorized(request: FastifyRequest, metricsToken?: string): boolean {
  if (metricsToken) {
    const header = request.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return false;
    return safeEqual(header.slice('Bearer '.length), metricsToken);
  }
  const remote = request.socket.remoteAddress ?? '';
  return LOOPBACK_ADDRESSES.has(remote);
}

interface ReadyChecks {
  database: 'ok' | 'down';
  migrations: 'ok' | 'pending' | 'drift';
  pgvector: 'ok' | 'down';
  worker: 'ok' | 'down' | 'unknown';
}

export async function registerHealthRoutes(app: FastifyInstance, deps: HealthDeps): Promise<void> {
  app.get('/health/live', async (request, reply) => {
    return reply.send(envelope(request, { status: 'ok' }));
  });

  app.get('/health/ready', async (request, reply) => {
    const worker = deps.workerHealth();
    const checks = await runReadyChecks(deps, worker.state);
    const ready =
      checks.database === 'ok' && checks.migrations === 'ok' && checks.pgvector === 'ok' && checks.worker === 'ok';
    // 让 Prometheus gauge 与 HTTP 探针共享同一真实状态源。
    app.kttReady = ready;
    const payload = {
      status: ready ? 'ok' : 'degraded',
      ...checks,
      workerLastTickAt: worker.lastTickAt,
    };
    return reply.status(ready ? 200 : 503).send(envelope(request, payload));
  });

  app.get('/metrics', async (request, reply) => {
    if (!deps.metricsEnabled) {
      return reply.status(404).send({
        error: {
          code: 'KTT_1003',
          message: '资源不存在',
          details: {},
          requestId: request.requestId,
        },
      });
    }
    if (!isMetricsAuthorized(request, deps.metricsToken)) {
      return reply.status(401).send({
        error: {
          code: 'KTT_1001',
          message: '未授权',
          details: {},
          requestId: request.requestId,
        },
      });
    }
    const uptimeSeconds = Math.floor((Date.now() - deps.startedAt.getTime()) / 1000);
    const lines = [
      '# HELP kouantong_uptime_seconds 进程运行时长（秒）',
      '# TYPE kouantong_uptime_seconds gauge',
      'kouantong_uptime_seconds ' + uptimeSeconds,
      '# HELP kouantong_ready 就绪状态（1=ready）',
      '# TYPE kouantong_ready gauge',
      'kouantong_ready ' + (app.kttReady ? 1 : 0),
      '',
    ];
    return reply.type('text/plain; version=0.0.4').send(lines.join('\n'));
  });

  app.get(API_BASE_PATH + '/health/ping', async (request, reply) => {
    return reply.send(envelope(request, { status: 'ok' }));
  });
}

async function runReadyChecks(
  deps: HealthDeps,
  workerState: 'ok' | 'down' | 'unknown',
): Promise<ReadyChecks> {
  const checks: ReadyChecks = { database: 'down', migrations: 'drift', pgvector: 'down', worker: workerState };
  try {
    await deps.context.pool.query('SELECT 1');
    checks.database = 'ok';
  } catch {
    return checks;
  }
  // 与启动期同源：账本 vs 迁移文件集合严格比对（审查 P1-13），而非只确认账本非空。
  try {
    const status = await migrationStatus(deps.context.pool, migrationsDir());
    if (status.drifted.length > 0 || status.missing.length > 0) {
      checks.migrations = 'drift';
    } else if (status.pending.length > 0) {
      checks.migrations = 'pending';
    } else {
      checks.migrations = 'ok';
    }
  } catch {
    checks.migrations = 'drift';
  }
  try {
    const ext = await deps.context.pool.query<{ extversion: string }>(
      "SELECT extversion FROM pg_extension WHERE extname = 'vector'",
    );
    checks.pgvector = ext.rows.length > 0 ? 'ok' : 'down';
  } catch {
    checks.pgvector = 'down';
  }
  return checks;
}

declare module 'fastify' {
  interface FastifyInstance {
    kttReady?: boolean;
  }
}
