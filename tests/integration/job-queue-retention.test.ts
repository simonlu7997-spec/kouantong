/**
 * 集成测试：队列重试退避/租约回收/死信 + 保留期批量清理（P2-7）。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { createRetentionCleanupHandler } from '../../packages/jobs/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;
let repositories: Repositories;
const JOB_TYPE = 'p2-7-test-' + randomUUID().slice(0, 8);
const cleanupAuditIds: string[] = [];
const cleanupOutboxIds: string[] = [];
const cleanupStorageKeys: string[] = [];
const DAY_MS = 24 * 60 * 60 * 1000;

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 6, applicationName: 'ktt-it-job-retention' });
  repositories = createRepositories(context.db);
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  await context.pool.query('DELETE FROM job_queue WHERE job_type = $1', [JOB_TYPE]);
  if (cleanupAuditIds.length > 0) await context.pool.query('DELETE FROM audit_logs WHERE id = ANY($1::uuid[])', [cleanupAuditIds]);
  if (cleanupOutboxIds.length > 0) await context.pool.query('DELETE FROM outbox_events WHERE id = ANY($1::uuid[])', [cleanupOutboxIds]);
  if (cleanupStorageKeys.length > 0) await context.pool.query('DELETE FROM idempotency_keys WHERE idempotency_key = ANY($1::text[])', [cleanupStorageKeys]);
  await context.close();
});

async function jobRow(id: string): Promise<{ status: string; attempts: number; run_at: Date; last_error: string | null }> {
  const res = await context.pool.query<{ status: string; attempts: number; run_at: Date; last_error: string | null }>(
    'SELECT status, attempts, run_at, last_error FROM job_queue WHERE id = $1',
    [id],
  );
  return res.rows[0]!;
}

describe('job_queue 重试与租约（P2-7）', () => {
  it('失败按指数退避（+抖动）重排，而不是固定 30s', async () => {
    const now = new Date();
    const id = await repositories.jobs.enqueue({ jobType: JOB_TYPE, payload: {}, runAt: new Date(now.getTime() - 1000), maxAttempts: 5 });
    await repositories.jobs.claim({ workerId: 'w1', limit: 5, at: now, jobTypes: [JOB_TYPE] });
    const failedAt = new Date();
    await repositories.jobs.fail({ id, error: 'boom', at: failedAt, baseDelayMs: 2000, maxDelayMs: 60000 });
    const row = await jobRow(id);
    expect(row.status).toBe('queued');
    expect(row.last_error).toBe('boom');
    const delay = row.run_at.getTime() - failedAt.getTime();
    // 第 1 次失败：base * 2^0 * (0.5..1.0) = 1000..2000ms
    expect(delay).toBeGreaterThanOrEqual(900);
    expect(delay).toBeLessThanOrEqual(2100);
  });

  it('达到 max_attempts 后进入 dead（死信），并由 counts() 观测', async () => {
    const now = new Date();
    const id = await repositories.jobs.enqueue({ jobType: JOB_TYPE, payload: {}, runAt: new Date(now.getTime() - 1000), maxAttempts: 1 });
    await repositories.jobs.claim({ workerId: 'w1', limit: 5, at: now, jobTypes: [JOB_TYPE] });
    await repositories.jobs.fail({ id, error: 'fatal', at: new Date() });
    expect((await jobRow(id)).status).toBe('dead');
    const counts = await repositories.jobs.counts();
    expect(counts.dead).toBeGreaterThanOrEqual(1);
  });

  it('回收租约过期的 running 任务（按类型隔离，不影响在跑任务）', async () => {
    const now = new Date();
    const id = await repositories.jobs.enqueue({ jobType: JOB_TYPE, payload: {}, runAt: new Date(now.getTime() - 1000), maxAttempts: 5 });
    await repositories.jobs.claim({ workerId: 'crashed-worker', limit: 5, at: now, jobTypes: [JOB_TYPE] });
    expect((await jobRow(id)).status).toBe('running');
    // 模拟该任务已卡住：把租约时间回拨到 1 小时前。
    await context.pool.query("UPDATE job_queue SET locked_at = now() - interval '1 hour' WHERE id = $1", [id]);
    const reclaimed = await repositories.jobs.reclaimStale({
      staleBefore: new Date(),
      limit: 50,
      at: new Date(),
      jobTypes: [JOB_TYPE],
    });
    expect(reclaimed).toBeGreaterThanOrEqual(1);
    expect((await jobRow(id)).status).toBe('queued');
  });
});

describe('保留期批量清理（P2-7）', () => {
  it('删除过期 idempotency/已发布 outbox/超期 audit，保留未过期数据', async () => {
    const now = new Date();
    // 过期幂等键（保留）+ 未过期幂等键（保留）
    const expiredKey = 'p2-7-' + randomUUID();
    const freshKey = 'p2-7-' + randomUUID();
    await repositories.idempotency.reserve({ scope: 'p2-7', key: expiredKey, requestHash: 'h', expiresAt: new Date(now.getTime() - DAY_MS) });
    await repositories.idempotency.reserve({ scope: 'p2-7', key: freshKey, requestHash: 'h', expiresAt: new Date(now.getTime() + DAY_MS) });
    cleanupStorageKeys.push(expiredKey, freshKey);

    const oldOutbox = await repositories.outbox.append({ aggregateType: 'test', aggregateId: randomUUID(), eventType: 'test.event', payload: {} });
    await repositories.outbox.markPublished(oldOutbox, new Date(now.getTime() - 30 * DAY_MS));
    cleanupOutboxIds.push(oldOutbox);
    const freshOutbox = await repositories.outbox.append({ aggregateType: 'test', aggregateId: randomUUID(), eventType: 'test.event', payload: {} });
    await repositories.outbox.markPublished(freshOutbox, new Date(now.getTime() - DAY_MS));
    cleanupOutboxIds.push(freshOutbox);

    const oldAudit = randomUUID();
    cleanupAuditIds.push(oldAudit);
    await context.pool.query(
      "INSERT INTO audit_logs (id, actor_type, action, resource_type, created_at) VALUES ($1, 'system', 'test', 'test', $2)",
      [oldAudit, new Date(now.getTime() - 4 * 365 * DAY_MS)],
    );

    const handler = createRetentionCleanupHandler({
      retention: repositories.retention,
      clock: { now: () => now },
      batchLimit: 100,
      conversationRetentionDays: 180,
      auditRetentionYears: 3,
      outboxRetentionDays: 7,
    });
    const result = await handler.run();
    expect(result.idempotencyKeys).toBeGreaterThanOrEqual(1);
    expect(result.outboxEvents).toBeGreaterThanOrEqual(1);
    expect(result.auditLogs).toBeGreaterThanOrEqual(1);

    // 共享测试库可能积压了超过 batchLimit 的过期行，单次清理未必轮到本用例的三条记录。
    // 有界轮询直到目标记录全部被处理，避免「批次被别的过期数据占满」的假失败。
    const targetsRemain = async (): Promise<boolean> => {
      const key = await context.pool.query('SELECT 1 FROM idempotency_keys WHERE idempotency_key = $1', [expiredKey]);
      const outbox = await context.pool.query('SELECT 1 FROM outbox_events WHERE id = $1', [oldOutbox]);
      const audit = await context.pool.query('SELECT 1 FROM audit_logs WHERE id = $1', [oldAudit]);
      return (key.rowCount ?? 0) > 0 || (outbox.rowCount ?? 0) > 0 || (audit.rowCount ?? 0) > 0;
    };
    for (let round = 0; round < 20 && (await targetsRemain()); round += 1) {
      await handler.run();
    }

    const remainingKeys = await context.pool.query<{ idempotency_key: string }>(
      'SELECT idempotency_key FROM idempotency_keys WHERE idempotency_key = ANY($1::text[])',
      [[expiredKey, freshKey]],
    );
    const remaining = remainingKeys.rows.map((r) => r.idempotency_key);
    expect(remaining).not.toContain(expiredKey);
    expect(remaining).toContain(freshKey);

    const remainingOutbox = await context.pool.query('SELECT id FROM outbox_events WHERE id = ANY($1::uuid[])', [[oldOutbox, freshOutbox]]);
    const outboxIds = remainingOutbox.rows.map((r) => r.id);
    expect(outboxIds).not.toContain(oldOutbox);
    expect(outboxIds).toContain(freshOutbox);

    const remainingAudit = await context.pool.query('SELECT id FROM audit_logs WHERE id = $1', [oldAudit]);
    expect(remainingAudit.rows).toHaveLength(0);
  });
});
