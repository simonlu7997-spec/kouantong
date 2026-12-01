/**
 * @ktt/api / bootstrap / job-handlers —— 后台任务 handler 与周期调度的统一装配（审查 P2-10）。
 *
 * API 进程内嵌消费者（bootstrap/server.ts）与独立 worker 进程（src/worker.ts）共用同一份
 * handler 集合与周期调度定义，避免两处漂移。handler 具体实现仍由各领域包（@ktt/jobs 端口）注册。
 */
import type { Env } from '@ktt/config';
import {
  MEMORY_RETENTION_JOB_TYPE,
  MEMORY_SUMMARY_SCAN_JOB_TYPE,
  RETENTION_CLEANUP_JOB_TYPE,
  RIDE_EXPIRY_JOB_TYPE,
  DETAIL_LEAD_RETENTION_JOB_TYPE,
  type JobHandler,
  type JobScheduleEntry,
} from '@ktt/jobs';
import { OUTBOX_DISPATCH_JOB_TYPE } from './payment.ts';
import { MERCHANT_SEARCH_ROLLOUT_JOB_TYPE } from '../services/merchant-search-rollout.ts';

/** 形如 JobWorker 的 handler 持有者（各领域用例暴露 worker 句柄）。 */
export interface JobHandlerSource {
  worker: { deps: { handlers: Record<string, JobHandler> } };
}

export interface JobHandlerSources {
  stay: JobHandlerSource;
  payment: JobHandlerSource;
  analytics: JobHandlerSource;
  catalog: { translationWorker: JobHandlerSource['worker'] };
  communication: { jobHandlers: Record<string, JobHandler> };
  /** 保留期清理 handler（P2-7）；由调用方注入日志/回调后合入。 */
  retentionCleanup: JobHandler;
  /** 叫车单过期清扫（v1.0.20）：置 expired 并清空精确位置。 */
  rideExpiry: JobHandler;
  /** 详情页留资过期清扫（T18）：置 expired 并清空加密联系方式。 */
  detailLeadRetention: JobHandler;
  /**
   * Phase 4：语义检索自动放量评估。仅当 MERCHANT_SEMANTIC_SEARCH_ROLLOUT=auto 时注册；
   * 未提供时不产生任何调度。
   */
  merchantSearchRollout?: JobHandler;
  /**
   * 记忆阶段 3 handler（任务 30）：开关关闭时为空对象，不注册任何摘要作业。
   */
  memory?: Record<string, JobHandler>;
}

/** 合并全部领域 handler 为单一批量消费集合。 */
export function collectJobHandlers(sources: JobHandlerSources): Record<string, JobHandler> {
  return {
    ...sources.stay.worker.deps.handlers,
    ...sources.payment.worker.deps.handlers,
    ...sources.analytics.worker.deps.handlers,
    ...sources.catalog.translationWorker.deps.handlers,
    ...sources.communication.jobHandlers,
    [RETENTION_CLEANUP_JOB_TYPE]: sources.retentionCleanup,
    [RIDE_EXPIRY_JOB_TYPE]: sources.rideExpiry,
    [DETAIL_LEAD_RETENTION_JOB_TYPE]: sources.detailLeadRetention,
    ...(sources.merchantSearchRollout
      ? { [MERCHANT_SEARCH_ROLLOUT_JOB_TYPE]: sources.merchantSearchRollout }
      : {}),
    ...(sources.memory ?? {}),
  };
}

/** 周期入队任务表（仅第一个消费循环执行入队，避免重复入队）。 */
export function buildWorkerSchedules(
  env: Env,
  options: { audioCleanupJobType: string },
): JobScheduleEntry[] {
  return [
    {
      // 按音频存储实例隔离（审查 P1-6 延伸）：使用 communication bootstrap 提供的实例作用域 job_type。
      jobType: options.audioCleanupJobType,
      dedupeKey: 'audio-cleanup',
      payload: {},
      everyMs: env.AUDIO_CLEANUP_INTERVAL_MINUTES * 60 * 1000,
    },
    {
      // P1-1：outbox 投递器周期驱动；与业务写入同事务的未发布事件在此收敛为分账任务。
      jobType: OUTBOX_DISPATCH_JOB_TYPE,
      dedupeKey: 'outbox-dispatch',
      payload: {},
      everyMs: 2000,
    },
    {
      // P2-7：保留期清理（幂等/批量上限）；每小时一轮。
      jobType: RETENTION_CLEANUP_JOB_TYPE,
      dedupeKey: 'retention-cleanup',
      payload: {},
      everyMs: 60 * 60 * 1000,
    },
    {
      // v1.0.20：叫车单 12 分钟有效期清扫；每分钟一轮，过期即清空精确位置。
      jobType: RIDE_EXPIRY_JOB_TYPE,
      dedupeKey: 'ride-expiry',
      payload: {},
      everyMs: 60 * 1000,
    },
    {
      // T18：详情页留资 7 天有效期清扫；每小时一轮，过期即清空联系方式密文。
      jobType: DETAIL_LEAD_RETENTION_JOB_TYPE,
      dedupeKey: 'detail-lead-retention',
      payload: {},
      everyMs: 60 * 60 * 1000,
    },
    // Phase 4：自动放量评估（默认关闭；auto 时按周期看 shadow 指标决定升档/回滚）。
    ...(env.MERCHANT_SEMANTIC_SEARCH_ROLLOUT === 'auto'
      ? [
          {
            jobType: MERCHANT_SEARCH_ROLLOUT_JOB_TYPE,
            dedupeKey: 'merchant-search-rollout',
            payload: {},
            everyMs: env.MERCHANT_SEARCH_ROLLOUT_INTERVAL_MINUTES * 60 * 1000,
          },
        ]
      : []),
    // 任务 30 / Memory Gate 3：仅当独立开关打开时才调度摘要生成与 180 天过期清理。
    ...(env.MEMORY_SUMMARY_STAGE3_ENABLED
      ? [
          {
            // 调度补齐（2026-11-09）：周期扫描待摘要会话并逐会话入队增量摘要。
            jobType: MEMORY_SUMMARY_SCAN_JOB_TYPE,
            dedupeKey: 'memory-summary-scan',
            payload: {},
            everyMs: env.MEMORY_SUMMARY_INTERVAL_MINUTES * 60 * 1000,
          },
          {
            jobType: MEMORY_RETENTION_JOB_TYPE,
            dedupeKey: 'memory-retention',
            payload: {},
            everyMs: env.MEMORY_RETENTION_INTERVAL_MINUTES * 60 * 1000,
          },
        ]
      : []),
  ];
}

