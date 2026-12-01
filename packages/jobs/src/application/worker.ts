/**
 * @ktt/jobs / application / worker —— 队列消费与重试（ARCH_SPEC §4.1 #15 / §7.7）
 * 消费端不感知具体业务：handler 由领域包注册（如住宿订单超时释放）。
 */
import type { ClaimedJob, ClockPort, JobHandler, JobQueuePort } from '../ports/index.ts';

export interface JobWorkerDeps {
  queue: JobQueuePort;
  workerId: string;
  handlers: Record<string, JobHandler>;
  clock: ClockPort;
  onError?: (job: ClaimedJob, error: unknown) => void;
  /**
   * 租约丢失回调（P0-3）：任务执行期间被回收并重新领取，本次结果已作废。
   * 业务侧据此告警；不要把这类任务计入成功。
   */
  onLeaseLost?: (job: ClaimedJob) => void;
  /** 租约时长（毫秒）：running 超过该时长未完成视为崩溃，可被回收（P2-7）。默认 5 分钟。 */
  leaseMs?: number;
  /** 每轮最多回收的僵死任务数（P2-7）。默认 50。 */
  staleReclaimLimit?: number;
}

export interface JobRunSummary {
  claimed: number;
  succeeded: number;
  failed: number;
  /** 结果被丢弃（租约已转手）的任务数；不计入 succeeded。 */
  leaseLost: number;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export class JobWorker {
  readonly deps: JobWorkerDeps;

  constructor(deps: JobWorkerDeps) {
    this.deps = deps;
  }

  register(jobType: string, handler: JobHandler): void {
    this.deps.handlers[jobType] = handler;
  }

  /** 领取并处理一批任务；返回本轮统计。 */
  async runOnce(limit = 5): Promise<JobRunSummary> {
    const now = this.deps.clock.now();
    const jobTypes = Object.keys(this.deps.handlers);
    // P2-7：先回收租约过期（进程崩溃）的 running 任务，避免其永久卡住。
    // 仅回收本消费者已注册的类型，避免跨消费者互相回收。
    await this.deps.queue.reclaimStale({
      staleBefore: new Date(now.getTime() - (this.deps.leaseMs ?? 5 * 60 * 1000)),
      limit: this.deps.staleReclaimLimit ?? 50,
      at: now,
      ...(jobTypes.length > 0 ? { jobTypes } : {}),
    });
    const jobs = await this.deps.queue.claim({
      workerId: this.deps.workerId,
      limit,
      at: now,
      ...(jobTypes.length > 0 ? { jobTypes } : {}),
    });
    let succeeded = 0;
    let failed = 0;
    let leaseLost = 0;
    const leaseMs = this.deps.leaseMs ?? 5 * 60 * 1000;

    for (const job of jobs) {
      // P0-3：claim 时 attempts 自增即租约令牌；后续完成/失败必须证明仍持有租约。
      const lease = { workerId: this.deps.workerId, attempts: job.attempts };
      const handler = this.deps.handlers[job.jobType];
      if (!handler) {
        await this.deps.queue.fail({
          id: job.id,
          error: 'no handler: ' + job.jobType,
          at: this.deps.clock.now(),
          lease,
        });
        failed += 1;
        continue;
      }

      // 执行期间持续续租，避免长任务被当作僵死任务回收后双跑。
      // 续租间隔取租约的 1/3；下限 10ms 仅为可测试性（生产 leaseMs 为分钟级）。
      const renewEveryMs = Math.max(10, Math.floor(leaseMs / 3));
      const renewal = setInterval(() => {
        void this.deps.queue
          .extendLease({ id: job.id, at: this.deps.clock.now(), leaseMs, lease })
          .catch(() => undefined);
      }, renewEveryMs);
      (renewal as unknown as { unref?: () => void }).unref?.();

      try {
        await handler(job.payload, job);
        const completed = await this.deps.queue.complete(job.id, this.deps.clock.now(), lease);
        if (completed) {
          succeeded += 1;
        } else {
          leaseLost += 1;
          this.deps.onLeaseLost?.(job);
        }
      } catch (error) {
        const recorded = await this.deps.queue.fail({
          id: job.id,
          error: messageOf(error),
          at: this.deps.clock.now(),
          lease,
        });
        if (recorded) failed += 1;
        else {
          leaseLost += 1;
          this.deps.onLeaseLost?.(job);
        }
        this.deps.onError?.(job, error);
      } finally {
        clearInterval(renewal);
      }
    }
    return { claimed: jobs.length, succeeded, failed, leaseLost };
  }
}
