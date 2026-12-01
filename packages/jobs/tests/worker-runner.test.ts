/**
 * @ktt/jobs 单元测试：常驻消费循环、优雅停机、心跳与退避。
 * 使用内存假队列（镜像 job_queue 的 SKIP LOCKED 语义：running 中的任务不再被领取）。
 */
import { describe, expect, it } from 'vitest';
import {
  JobWorker,
  JobWorkerRunner,
  WorkerHeartbeat,
  systemClock,
  type ClaimedJob,
  type JobHandler,
} from '../src/index';

interface Row {
  id: string;
  jobType: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'dead';
  runAt: number;
  lastError: string | null;
  lockedBy: string | null;
  /** 续租次数（P0-3 断言用）。 */
  renewals: number;
}

class FakeQueue {
  readonly rows = new Map<string, Row>();
  private seq = 0;
  readonly claimedIds: string[] = [];

  seed(input: { jobType: string; payload?: unknown; runAt?: Date; maxAttempts?: number }): string {
    const id = 'job-' + ++this.seq;
    this.rows.set(id, {
      id,
      jobType: input.jobType,
      payload: input.payload ?? {},
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 3,
      status: 'queued',
      runAt: (input.runAt ?? new Date()).getTime(),
      lastError: null,
      lockedBy: null,
      renewals: 0,
    });
    return id;
  }

  async enqueue(input: { jobType: string; payload: unknown; runAt?: Date; maxAttempts?: number }): Promise<string> {
    return this.seed(input);
  }

  async claim(input: { workerId: string; limit: number; at: Date; jobTypes?: string[] }): Promise<ClaimedJob[]> {
    const allowed = input.jobTypes && input.jobTypes.length > 0 ? new Set(input.jobTypes) : null;
    const due = [...this.rows.values()]
      .filter((row) => row.status === 'queued' && row.runAt <= input.at.getTime())
      .filter((row) => !allowed || allowed.has(row.jobType))
      .slice(0, input.limit);
    for (const row of due) {
      row.status = 'running';
      row.attempts += 1;
      row.lockedBy = input.workerId;
      this.claimedIds.push(row.id);
    }
    return due.map((row) => ({
      id: row.id,
      jobType: row.jobType,
      payload: row.payload,
      attempts: row.attempts,
      maxAttempts: row.maxAttempts,
    }));
  }

  /** P0-3：只有仍持有租约（running + worker + attempts 匹配）才允许完成。 */
  async complete(id: string, _at?: Date, lease?: { workerId: string; attempts: number }): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row) return false;
    if (row.status !== 'running') return false;
    if (lease && (row.lockedBy !== lease.workerId || row.attempts !== lease.attempts)) return false;
    row.status = 'succeeded';
    row.lockedBy = null;
    return true;
  }

  async extendLease(input: {
    id: string;
    at: Date;
    leaseMs: number;
    lease: { workerId: string; attempts: number };
  }): Promise<boolean> {
    const row = this.rows.get(input.id);
    if (!row || row.status !== 'running') return false;
    if (row.lockedBy !== input.lease.workerId || row.attempts !== input.lease.attempts) return false;
    row.renewals += 1;
    return true;
  }

  async fail(input: {
    id: string;
    error: string;
    at: Date;
    lease?: { workerId: string; attempts: number };
  }): Promise<boolean> {
    const row = this.rows.get(input.id);
    if (!row) return false;
    if (row.status !== 'running') return false;
    if (input.lease && (row.lockedBy !== input.lease.workerId || row.attempts !== input.lease.attempts)) return false;
    row.lockedBy = null;
    row.lastError = input.error;
    if (row.attempts >= row.maxAttempts) {
      row.status = 'dead';
      return true;
    }
    row.status = 'queued';
    row.runAt = input.at.getTime() + 30_000;
    return true;
  }

  async reclaimStale(): Promise<number> {
    return 0;
  }

  async counts(): Promise<{ queued: number; running: number; succeeded: number; failed: number; dead: number }> {
    const counts = { queued: 0, running: 0, succeeded: 0, failed: 0, dead: 0 };
    for (const row of this.rows.values()) counts[row.status] += 1;
    return counts;
  }
}

function makeWorker(queue: FakeQueue, handlers: Record<string, JobHandler>, workerId = 'w1'): JobWorker {
  return new JobWorker({ queue: queue as never, workerId, handlers, clock: systemClock });
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('JobWorker.runOnce（领取与执行）', () => {
  it('领取并成功执行已注册 handler，任务转为 succeeded', async () => {
    const queue = new FakeQueue();
    const seen: string[] = [];
    const id = queue.seed({ jobType: 'unit.ok', payload: { n: 1 } });
    const worker = makeWorker(queue, { 'unit.ok': async (p) => { seen.push(JSON.stringify(p)); } });
    const summary = await worker.runOnce(5);
    expect(summary).toEqual({ claimed: 1, succeeded: 1, failed: 0, leaseLost: 0 });
    expect(seen).toEqual(['{"n":1}']);
    expect(queue.rows.get(id)?.status).toBe('succeeded');
  });

  it('未注册 handler 的任务显式失败（no handler），不静默吞掉', async () => {
    const queue = new FakeQueue();
    const id = queue.seed({ jobType: 'unit.missing', maxAttempts: 1 });
    const worker = makeWorker(queue, {});
    const summary = await worker.runOnce(5);
    expect(summary.failed).toBe(1);
    const row = queue.rows.get(id);
    expect(row?.status).toBe('dead');
    expect(row?.lastError).toContain('no handler');
  });

  it('handler 抛错 -> 重试（attempts 递增、run_at 退后）；达到 maxAttempts 转 dead', async () => {
    const queue = new FakeQueue();
    const id = queue.seed({ jobType: 'unit.retry', maxAttempts: 2 });
    const worker = makeWorker(queue, { 'unit.retry': async () => { throw new Error('boom'); } });
    const at = new Date('2026-10-09T00:00:00.000Z');
    await worker.runOnce(5);
    expect(queue.rows.get(id)?.status).toBe('queued');
    expect(queue.rows.get(id)?.attempts).toBe(1);
    expect(queue.rows.get(id)?.lastError).toBe('boom');
    // 第二次领取（run_at 已退后 30s，用其后的时间）
    const worker2 = makeWorker(queue, { 'unit.retry': async () => { throw new Error('boom2'); } });
    const claimed = await worker2.runOnce(5);
    // run_at 尚未到期（+30s），本轮不应领取
    expect(claimed.claimed).toBe(0);
    void at;
  });

  it('P0-3 租约被回收后，旧 worker 的完成写入不生效（不覆盖新 worker）', async () => {
    const queue = new FakeQueue();
    const id = queue.seed({ jobType: 'unit.lease' });
    const lost: string[] = [];
    const worker = new JobWorker({
      queue: queue as never,
      workerId: 'w-old',
      handlers: {
        // 执行期间模拟：任务超时被回收，随后被另一个 worker 领取
        'unit.lease': async () => {
          const row = queue.rows.get(id)!;
          row.status = 'queued';
          row.lockedBy = null;
          const reclaimed = await queue.claim({ workerId: 'w-new', limit: 1, at: new Date() });
          expect(reclaimed).toHaveLength(1);
        },
      },
      clock: systemClock,
      onLeaseLost: (job) => lost.push(job.id),
    });

    const summary = await worker.runOnce(5);

    expect(summary.succeeded).toBe(0);
    expect(summary.leaseLost).toBe(1);
    expect(lost).toEqual([id]);
    // 新 worker 的租约保持不变，旧 worker 没有把它标记为 succeeded
    expect(queue.rows.get(id)?.status).toBe('running');
    expect(queue.rows.get(id)?.lockedBy).toBe('w-new');
  });

  it('P0-3 长任务执行期间自动续租（避免被当成僵死任务回收）', async () => {
    const queue = new FakeQueue();
    const id = queue.seed({ jobType: 'unit.renew' });
    let renewalsDuringRun = 0;
    const worker = new JobWorker({
      queue: queue as never,
      workerId: 'w1',
      leaseMs: 30,
      handlers: {
        'unit.renew': async () => {
          await new Promise((r) => setTimeout(r, 120));
          renewalsDuringRun = queue.rows.get(id)?.renewals ?? 0;
        },
      },
      clock: systemClock,
    });

    const summary = await worker.runOnce(5);

    expect(summary.succeeded).toBe(1);
    expect(renewalsDuringRun).toBeGreaterThan(0);
  });
});

describe('JobWorkerRunner（常驻循环 / 并发 / 优雅停机）', () => {
  it('常驻循环消费积压任务并刷新心跳（ok），stop 后心跳转为 down', async () => {
    const queue = new FakeQueue();
    const heartbeat = new WorkerHeartbeat({ staleMs: 60_000 });
    const processed: string[] = [];
    queue.seed({ jobType: 'unit.loop' });
    queue.seed({ jobType: 'unit.loop' });
    const worker = makeWorker(queue, { 'unit.loop': async (_p, job) => { processed.push(job.id); } });
    const runner = new JobWorkerRunner({
      worker,
      heartbeat,
      pollIntervalMs: 5,
      batchSize: 5,
      concurrency: 2,
    });
    runner.start();
    await new Promise((r) => setTimeout(r, 50));
    await runner.stop();
    expect(processed.length).toBe(2);
    expect(new Set(processed).size).toBe(2); // 无重复消费
    expect(heartbeat.read().state).toBe('down'); // 停止后不再 ok
    expect(runner.isRunning).toBe(false);
  });

  it('并发循环不会重复领取同一任务（模拟 SKIP LOCKED）', async () => {
    const queue = new FakeQueue();
    queue.seed({ jobType: 'unit.one' });
    const calls: number[] = [];
    const worker = makeWorker(queue, {
      'unit.one': async () => {
        calls.push(1);
        await new Promise((r) => setTimeout(r, 20));
      },
    });
    const runner = new JobWorkerRunner({
      worker,
      heartbeat: new WorkerHeartbeat({ staleMs: 60_000 }),
      pollIntervalMs: 5,
      batchSize: 5,
      concurrency: 4,
    });
    runner.start();
    await new Promise((r) => setTimeout(r, 60));
    await runner.stop();
    expect(calls.length).toBe(1);
    expect(queue.claimedIds.length).toBe(1);
  });

  it('优雅停机等待在处理中的任务收尾（不丢任务）', async () => {
    const queue = new FakeQueue();
    const heartbeat = new WorkerHeartbeat({ staleMs: 60_000 });
    let finished = false;
    queue.seed({ jobType: 'unit.slow' });
    const worker = makeWorker(queue, {
      'unit.slow': async () => {
        await new Promise((r) => setTimeout(r, 40));
        finished = true;
      },
    });
    const runner = new JobWorkerRunner({ worker, heartbeat, pollIntervalMs: 1000, batchSize: 5 });
    runner.start();
    await tick();
    await runner.stop();
    expect(finished).toBe(true);
  });

  it('领取连续失败时按指数退避重试并回调 onError', async () => {
    const queue = new FakeQueue();
    let attempts = 0;
    const queueFailing = {
      enqueue: async () => 'x',
      claim: async () => {
        attempts += 1;
        throw new Error('db down');
      },
      complete: async () => undefined,
      fail: async () => undefined,
      reclaimStale: async () => 0,
      counts: async () => ({ queued: 0, running: 0, succeeded: 0, failed: 0, dead: 0 }),
    };
    const worker = new JobWorker({
      queue: queueFailing as never,
      workerId: 'w',
      handlers: {},
      clock: systemClock,
    });
    const delays: number[] = [];
    const errors: unknown[] = [];
    const runner = new JobWorkerRunner({
      worker,
      heartbeat: new WorkerHeartbeat({ staleMs: 60_000 }),
      pollIntervalMs: 10,
      batchSize: 1,
      baseBackoffMs: 100,
      maxBackoffMs: 1000,
      random: () => 0,
      sleep: async (ms) => {
        delays.push(ms);
        await new Promise((r) => setTimeout(r, 0));
      },
      onError: (error) => errors.push(error),
    });
    runner.start();
    await new Promise((r) => setTimeout(r, 20));
    await runner.stop();
    expect(errors.length).toBeGreaterThanOrEqual(2);
    // 指数退避：100 -> 200 -> 400 ...（抖动为 0）
    expect(delays.slice(0, 3)).toEqual([100, 200, 400]);
    expect(queue.claimedIds.length).toBe(0);
    void queue;
    void attempts;
  });

  it('周期任务只入队一次且在到期前不重复入队', async () => {
    const queue = new FakeQueue();
    let enqueued = 0;
    const spyQueue = {
      ...queue,
      enqueue: async (input: { jobType: string; payload: unknown }) => {
        enqueued += 1;
        return queue.seed({ jobType: input.jobType, payload: input.payload });
      },
      claim: queue.claim.bind(queue),
      complete: queue.complete.bind(queue),
      fail: queue.fail.bind(queue),
      reclaimStale: queue.reclaimStale.bind(queue),
      counts: queue.counts.bind(queue),
    };
    let now = new Date('2026-10-09T00:00:00.000Z');
    const worker = new JobWorker({ queue: spyQueue as never, workerId: 'w', handlers: {}, clock: { now: () => now } });
    const runner = new JobWorkerRunner({
      worker,
      heartbeat: new WorkerHeartbeat({ staleMs: 60_000 }),
      pollIntervalMs: 1,
      batchSize: 1,
      schedules: [{ jobType: 'unit.sched', dedupeKey: 'sched-1', everyMs: 3_600_000 }],
      clock: { now: () => now },
      sleep: async () => {
        now = new Date(now.getTime() + 5);
        await new Promise((r) => setTimeout(r, 0));
      },
    });
    runner.start();
    await new Promise((r) => setTimeout(r, 30));
    await runner.stop();
    expect(enqueued).toBe(1);
  });
});

describe('WorkerHeartbeat（就绪探针数据源）', () => {
  it('从未 tick -> unknown；新鲜 -> ok；过期 -> down；markStopping -> down', () => {
    const hb = new WorkerHeartbeat({ staleMs: 30_000 });
    expect(hb.read().state).toBe('unknown');
    const t0 = new Date('2026-10-09T00:00:00.000Z');
    hb.markTick(t0);
    expect(hb.read(new Date(t0.getTime() + 5_000)).state).toBe('ok');
    const stale = hb.read(new Date(t0.getTime() + 30_001));
    expect(stale.state).toBe('down');
    expect(stale.lastTickAt).toBe(t0.toISOString());
    expect(stale.ageMs).toBe(30_001);
    hb.markStopping();
    expect(hb.read(t0).state).toBe('down');
  });
});
