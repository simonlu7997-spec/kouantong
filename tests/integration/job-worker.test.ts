/**
 * 集成测试：后台任务消费者（真实 PostgreSQL job_queue）与就绪探针真实性。
 *
 * 覆盖：
 *  - 常驻循环经 FOR UPDATE SKIP LOCKED 领取并消费任务（入队 -> 被消费 -> succeeded）；
 *  - jobQueue 重试语义（失败重排、attempts 递增）与 dedupeKey 去重；
 *  - 心跳驱动 /health/ready：新鲜 -> 200/ok；从未 tick 与过期/停止 -> 503/非 ok（不再用 unknown 冒充可用）。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { buildIdentityUseCases } from '../../apps/api/src/bootstrap/identity.ts';
import { buildCommunicationUseCases } from '../../apps/api/src/bootstrap/communication.ts';
import { buildServer } from '../../apps/api/src/bootstrap/server.ts';
import {
  JobWorker,
  JobWorkerRunner,
  WorkerHeartbeat,
  systemClock,
  type ClaimedJob,
} from '../../packages/jobs/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
const ECHO_JOB_TYPE = 'it.worker.echo';
const RETRY_JOB_TYPE = 'it.worker.retry';

let context: DbContext;
let repositories: Repositories;
const createdJobIds: string[] = [];

async function waitFor(check: () => Promise<boolean>, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function jobStatus(id: string): Promise<string | null> {
  const res = await context.pool.query<{ status: string }>('SELECT status FROM job_queue WHERE id = $1', [id]);
  return res.rows[0]?.status ?? null;
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-job-worker' });
  repositories = createRepositories(context.db);
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (createdJobIds.length > 0) {
    await context.pool.query('DELETE FROM job_queue WHERE id = ANY($1::uuid[])', [createdJobIds]);
  }
  await context.close();
});

describe('常驻消费者（真实 job_queue）', () => {
  it('入队 -> 被消费者领取执行 -> 任务 succeeded', async () => {
    const id = await repositories.jobs.enqueue({
      jobType: ECHO_JOB_TYPE,
      payload: { v: 'p0-1' },
      dedupeKey: 'it-echo-' + randomUUID(),
    });
    createdJobIds.push(id);

    const seen: unknown[] = [];
    const worker = new JobWorker({
      queue: repositories.jobs,
      workerId: 'it-job-worker-' + randomUUID().slice(0, 8),
      handlers: { [ECHO_JOB_TYPE]: async (payload: unknown) => { seen.push(payload); } },
      clock: systemClock,
    });
    const heartbeat = new WorkerHeartbeat({ staleMs: 30_000 });
    const runner = new JobWorkerRunner({ worker, heartbeat, pollIntervalMs: 25, batchSize: 5, concurrency: 2 });
    runner.start();
    try {
      const ok = await waitFor(async () => (await jobStatus(id)) === 'succeeded');
      expect(ok).toBe(true);
      expect(seen).toEqual([{ v: 'p0-1' }]);
      expect(heartbeat.read().state).toBe('ok');
    } finally {
      await runner.stop();
    }
    // 优雅停机后心跳立即转为不可用
    expect(heartbeat.read().state).toBe('down');
    expect(runner.isRunning).toBe(false);
  });

  it('dedupeKey 去重：活跃任务不重复入队', async () => {
    const dedupeKey = 'it-dedupe-' + randomUUID();
    const first = await repositories.jobs.enqueue({ jobType: ECHO_JOB_TYPE, payload: {}, dedupeKey });
    const second = await repositories.jobs.enqueue({ jobType: ECHO_JOB_TYPE, payload: {}, dedupeKey });
    createdJobIds.push(first);
    expect(second).toBe(first);
    const count = await context.pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM job_queue WHERE dedupe_key = $1',
      [dedupeKey],
    );
    expect(count.rows[0]?.n).toBe('1');
  });

  it('失败重试语义：attempts 递增并按退避重排；再次执行成功后 succeeded', async () => {
    const id = await repositories.jobs.enqueue({
      jobType: RETRY_JOB_TYPE,
      payload: {},
      dedupeKey: 'it-retry-' + randomUUID(),
      maxAttempts: 3,
    });
    createdJobIds.push(id);

    const failing = new JobWorker({
      queue: repositories.jobs,
      workerId: 'it-retry-w1-' + randomUUID().slice(0, 6),
      handlers: { [RETRY_JOB_TYPE]: async () => { throw new Error('it boom'); } },
      clock: systemClock,
    });
    // 同一时刻可能还有别的到期任务，一次 runOnce(5) 未必轮到本单；
    // 轮询到「本单 attempts = 1」为止，避免用「claimed >= 1」这种会被别的任务满足的断言。
    const readJob = async (): Promise<{ status: string; attempts: number; last_error: string | null } | undefined> => {
      const result = await context.pool.query<{ status: string; attempts: number; last_error: string | null }>(
        'SELECT status, attempts, last_error FROM job_queue WHERE id = $1',
        [id],
      );
      return result.rows[0];
    };
    for (let round = 0; round < 10; round += 1) {
      const before = await readJob();
      if (before?.attempts === 1) break;
      await failing.runOnce(5);
    }
    const afterFail = await readJob();
    expect(afterFail?.status).toBe('queued');
    expect(afterFail?.attempts).toBe(1);
    expect(afterFail?.last_error).toBe('it boom');

    // 让重排后的任务立即到期（用数据库时间回退 1 秒，消除 worker 系统时钟与 DB 时钟的毫秒偏差），
    // 再次领取并成功；同样轮询到本单落库为 succeeded，而不是只看「有任务成功」。
    await context.pool.query("UPDATE job_queue SET run_at = now() - interval '1 second' WHERE id = $1", [id]);
    const succeeding = new JobWorker({
      queue: repositories.jobs,
      workerId: 'it-retry-w2-' + randomUUID().slice(0, 6),
      handlers: { [RETRY_JOB_TYPE]: async (_p: unknown, job: ClaimedJob) => { void job; } },
      clock: systemClock,
    });
    let reachedSucceeded = false;
    for (let round = 0; round < 10; round += 1) {
      await succeeding.runOnce(5);
      const row = await readJob();
      if (row?.status === 'succeeded') {
        reachedSucceeded = true;
        break;
      }
      await context.pool.query("UPDATE job_queue SET run_at = now() - interval '1 second' WHERE id = $1", [id]);
    }
    expect(reachedSucceeded).toBe(true);
    const final = await readJob();
    expect(final?.status).toBe('succeeded');
    expect(final?.attempts).toBe(2);
  });
});

describe('就绪探针以真实心跳为准', () => {
  async function buildProbeApp(heartbeat: WorkerHeartbeat) {
    const ctx = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-job-probe' });
    const identity = buildIdentityUseCases({ env, repositories: createRepositories(ctx.db) });
    const app = await buildServer({ env, context: ctx, identity, workerHeartbeat: heartbeat, startedAt: new Date() });
    await app.ready();
    return app;
  }

  it('从未 tick -> 503 且 worker=unknown，不再冒充可用', async () => {
    const app = await buildProbeApp(new WorkerHeartbeat({ staleMs: 30_000 }));
    try {
      const res = await app.inject({ method: 'GET', url: '/health/ready' });
      expect(res.statusCode).toBe(503);
      const data = res.json().data;
      expect(data.status).toBe('degraded');
      expect(data.worker).toBe('unknown');
      expect(data.workerLastTickAt).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('心跳新鲜 -> 200 且 worker=ok，并回传 lastTickAt', async () => {
    const heartbeat = new WorkerHeartbeat({ staleMs: 30_000 });
    heartbeat.markTick(new Date());
    const app = await buildProbeApp(heartbeat);
    try {
      const res = await app.inject({ method: 'GET', url: '/health/ready' });
      expect(res.statusCode).toBe(200);
      const data = res.json().data;
      expect(data.status).toBe('ok');
      expect(data.worker).toBe('ok');
      expect(typeof data.workerLastTickAt).toBe('string');
    } finally {
      await app.close();
    }
  });

  it('心跳过期 -> 503 且 worker=down', async () => {
    const heartbeat = new WorkerHeartbeat({ staleMs: 1000 });
    heartbeat.markTick(new Date(Date.now() - 5000));
    const app = await buildProbeApp(heartbeat);
    try {
      const res = await app.inject({ method: 'GET', url: '/health/ready' });
      expect(res.statusCode).toBe(503);
      expect(res.json().data.worker).toBe('down');
    } finally {
      await app.close();
    }
  });

  it('停掉消费者 -> 心跳立即 down，探针转为不健康（负例）', async () => {
    const heartbeat = new WorkerHeartbeat({ staleMs: 30_000 });
    const worker = new JobWorker({
      queue: repositories.jobs,
      workerId: 'it-stop-' + randomUUID().slice(0, 8),
      handlers: { [ECHO_JOB_TYPE]: async () => undefined },
      clock: systemClock,
    });
    const runner = new JobWorkerRunner({ worker, heartbeat, pollIntervalMs: 25, batchSize: 5 });
    runner.start();
    await waitFor(async () => heartbeat.read().state === 'ok', 2000);
    expect(heartbeat.read().state).toBe('ok');
    await runner.stop();
    expect(heartbeat.read().state).toBe('down');

    const app = await buildProbeApp(heartbeat);
    try {
      const res = await app.inject({ method: 'GET', url: '/health/ready' });
      expect(res.statusCode).toBe(503);
      expect(res.json().data.worker).toBe('down');
    } finally {
      await app.close();
    }
  });
});

describe('通信领域 handler 注册（P1-6 闭合）', () => {
  it('communication bootstrap 注册音频 24h 清理 handler，且可被队列消费者调用', () => {
    const communication = buildCommunicationUseCases({ env });
    const handler = communication.jobHandlers[communication.audioCleanup.jobType];
    expect(typeof handler).toBe('function');
  });
});
