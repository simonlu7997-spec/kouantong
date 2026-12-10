/**
 * @ktt/jobs / application / runner —— 常驻消费循环（ARCH_SPEC §4.1 #15 / §7.7）。
 *
 * 生命周期：
 *  - start()：启动 N 个并发消费循环，每轮调用 JobWorker.runOnce(batchSize)；
 *  - 领取由 job_queue 的 FOR UPDATE SKIP LOCKED 保证，多循环/多进程不会重复消费同一任务；
 *  - 空闲按 pollIntervalMs 轮询；有任务则立即继续领取（尽快清空积压）；
 *  - 领取/执行异常按指数退避 + 抖动重试，避免数据库或上游故障时形成重试风暴；
 *  - stop()：停止领取，等待在处理中的任务收尾（SIGTERM 优雅停机）。
 *
 * 运行时由 apps/api 的 API 进程内持有（不新增常驻服务/独立进程）。
 */
import type { ClockPort } from '../ports/index.ts';
import type { WorkerHeartbeat } from './heartbeat.ts';
import type { JobRunSummary, JobWorker } from './worker.ts';

export interface JobScheduleEntry {
  /** 任务类型；须已在 worker 注册 handler。 */
  jobType: string;
  /** 入队载荷。 */
  payload?: unknown;
  /** 幂等键：命中活跃任务时不重复入队。 */
  dedupeKey?: string;
  /** 调度间隔（毫秒）；设置了 dailyAtHour 时仅作兜底。 */
  everyMs: number;
  /**
   * 每天定点执行（服务器本地时间 0–23）。
   * 到点后当天只触发一次；进程若在当天晚些时候重启，会补跑一次（重启不丢当日任务）。
   */
  dailyAtHour?: number;
}

export interface JobWorkerRunnerDeps {
  worker: JobWorker;
  heartbeat: WorkerHeartbeat;
  /** 空闲轮询间隔（毫秒）。 */
  pollIntervalMs: number;
  /** 每轮领取上限（批大小）。 */
  batchSize: number;
  /** 并发消费循环数；共享 SKIP LOCKED，不会重复领取。 */
  concurrency?: number;
  /** 异常时的基础退避（毫秒）。 */
  baseBackoffMs?: number;
  /** 异常退避上限（毫秒）。 */
  maxBackoffMs?: number;
  /** 周期入队任务（只由第一个循环负责，避免重复入队）。 */
  schedules?: JobScheduleEntry[];
  clock?: ClockPort;
  onError?: (error: unknown) => void;
  onTick?: (summary: JobRunSummary, workerId: string) => void;
  /** 可注入 sleep（测试用假时钟/立即返回）。 */
  sleep?: (ms: number) => Promise<void>;
  /** 退避抖动的随机源（测试注入确定性实现）。 */
  random?: () => number;
}

export class JobWorkerRunner {
  private readonly deps: JobWorkerRunnerDeps;
  private running = false;
  private stopping = false;
  private loops: Promise<void>[] = [];
  private backoffMs = 0;
  private readonly sleepers = new Set<() => void>();
  private readonly scheduledAt = new Map<string, number>();
  /** 定点任务当天是否已触发：key = 调度键，value = YYYY-M-D。 */
  private readonly dailyDone = new Map<string, string>();

  constructor(deps: JobWorkerRunnerDeps) {
    this.deps = deps;
  }

  get isRunning(): boolean {
    return this.running;
  }

  get lastBackoffMs(): number {
    return this.backoffMs;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.backoffMs = 0;
    this.deps.heartbeat.markStarted();
    const concurrency = Math.max(1, this.deps.concurrency ?? 1);
    this.loops = Array.from({ length: concurrency }, (_, index) => this.loop(index));
  }

  /** 优雅停机：停止领取并等待在处理中的任务收尾。 */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.stopping = true;
    this.deps.heartbeat.markStopping();
    this.wakeAll();
    await Promise.all(this.loops);
    this.loops = [];
    this.running = false;
  }

  private now(): Date {
    return this.deps.clock?.now() ?? new Date();
  }

  private async loop(index: number): Promise<void> {
    while (!this.stopping) {
      let delayMs: number;
      try {
        if (index === 0) await this.enqueueDueSchedules();
        const summary = await this.deps.worker.runOnce(this.deps.batchSize);
        this.backoffMs = 0;
        this.deps.heartbeat.markTick(this.now());
        this.deps.onTick?.(summary, this.deps.worker.deps.workerId);
        delayMs = summary.claimed > 0 ? 0 : this.deps.pollIntervalMs;
      } catch (error) {
        this.deps.onError?.(error);
        delayMs = this.nextBackoff();
      }
      if (this.stopping) break;
      if (delayMs > 0) await this.sleep(delayMs);
    }
  }

  private async enqueueDueSchedules(): Promise<void> {
    const schedules = this.deps.schedules ?? [];
    for (const entry of schedules) {
      const key = entry.dedupeKey ?? entry.jobType;
      const now = this.now();
      if (entry.dailyAtHour !== undefined) {
        const dayKey = now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate();
        // 未到点 / 当天已跑过：跳过。
        if (now.getHours() < entry.dailyAtHour) continue;
        if (this.dailyDone.get(key) === dayKey) continue;
        this.dailyDone.set(key, dayKey);
      } else {
        const last = this.scheduledAt.get(key);
        if (last !== undefined && now.getTime() - last < entry.everyMs) continue;
        this.scheduledAt.set(key, now.getTime());
      }
      await this.deps.worker.deps.queue.enqueue({
        jobType: entry.jobType,
        payload: entry.payload ?? {},
        runAt: now,
        ...(entry.dedupeKey ? { dedupeKey: entry.dedupeKey } : {}),
      });
    }
  }

  private nextBackoff(): number {
    const base = this.deps.baseBackoffMs ?? 250;
    const max = this.deps.maxBackoffMs ?? 30_000;
    this.backoffMs = this.backoffMs === 0 ? base : Math.min(max, this.backoffMs * 2);
    const jitter = this.backoffMs * 0.2 * (this.deps.random ? this.deps.random() : Math.random());
    return Math.min(max, Math.round(this.backoffMs + jitter));
  }

  private sleep(ms: number): Promise<void> {
    if (this.deps.sleep) return this.deps.sleep(ms);
    return new Promise<void>((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        this.sleepers.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      this.sleepers.add(wake);
    });
  }

  private wakeAll(): void {
    for (const wake of [...this.sleepers]) wake();
  }
}
