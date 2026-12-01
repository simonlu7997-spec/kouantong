/**
 * @ktt/jobs / ports —— PostgreSQL job_queue 的领域端口（ARCH_SPEC §4.1 #15 / §7.7）
 */
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'dead';

/** 队列可观测分桶（P3-2）：`retrying` = 失败过、正在退避重试的 queued 任务。 */
export interface JobQueueMetrics {
  queued: number;
  retrying: number;
  running: number;
  succeeded: number;
  dead: number;
}

export interface ClaimedJob {
  id: string;
  jobType: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
}

/**
 * 租约所有权（P0-3）：claim 时写定 workerId，attempts 自增即为租约令牌。
 * complete / fail / extendLease 必须携带该令牌并以条件更新校验，
 * 避免租约过期被回收后旧 worker 覆盖新 worker 的结果。
 */
export interface JobLease {
  workerId: string;
  attempts: number;
}

export interface JobCompleteResult {
  completed: boolean;
}
export interface JobFailResult {
  failed: boolean;
}

export interface JobEnqueueInput {
  jobType: string;
  payload: unknown;
  runAt?: Date;
  dedupeKey?: string;
  maxAttempts?: number;
  priority?: number;
}

export interface JobQueuePort {
  /** 入队；dedupeKey 命中活跃任务时不重复入队。 */
  enqueue(input: JobEnqueueInput): Promise<string>;
  /**
   * 以 FOR UPDATE SKIP LOCKED 领取一批到期任务。
   * jobTypes 非空时只领取已注册 handler 的任务类型，避免消费者领取自己无法处理的任务。
   */
  claim(input: { workerId: string; limit: number; at: Date; jobTypes?: string[] }): Promise<ClaimedJob[]>;
  /** 完成任务；仅当仍持有租约（status=running 且 worker/attempts 匹配）时生效。 */
  complete(id: string, at: Date, lease: JobLease): Promise<boolean>;
  /** 续租：任务执行期间刷新 locked_at，避免被当成僵死任务回收。 */
  extendLease(input: { id: string; at: Date; leaseMs: number; lease: JobLease }): Promise<boolean>;
  /**
   * 失败重试（P2-7）：按 attempts 计算指数退避 + 抖动；达到 max_attempts 置为 dead（死信）。
   * baseDelayMs / maxDelayMs 用于测试与调优。
   */
  fail(input: {
    id: string;
    error: string;
    at: Date;
    baseDelayMs?: number;
    maxDelayMs?: number;
    lease?: JobLease;
  }): Promise<boolean>;
  /**
   * 回收租约过期的 running 任务（P2-7）：locked_at < staleBefore 的任务回到 queued，
   * 避免进程崩溃导致任务永久卡住。返回回收数量。
   */
  reclaimStale(input: { staleBefore: Date; limit: number; at: Date; jobTypes?: string[] }): Promise<number>;
  /**
   * 可观测（P2-7 / P3-2）：各桶任务数，含 dead-letter。
   *
   * 不用 Record<JobStatus, number>：`failed` 状态从不被写入（失败会回到 queued 等待退避，
   * 或进入 dead），恒为 0 的桶没有观测价值。用 `retrying` 表达「失败后等待重试」。
   */
  counts(): Promise<JobQueueMetrics>;
}

export interface ClockPort {
  now(): Date;
}

export const systemClock: ClockPort = { now: () => new Date() };

export type JobHandler = (payload: unknown, job: ClaimedJob) => Promise<void>;
