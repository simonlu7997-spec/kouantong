/**
 * @ktt/api / bootstrap / analytics —— 埋点与报表用例装配（ARCH_SPEC §4.1 #13 / Task 23）。
 * 日聚合与数据保留 handler 注册到 @ktt/jobs 的 JobWorker（队列领取为 FOR UPDATE SKIP LOCKED）。
 */
import { JobWorker, systemClock } from '@ktt/jobs';
import type { Repositories } from '@ktt/db';
import {
  ANALYTICS_DAILY_AGGREGATE_JOB_TYPE,
  ANALYTICS_RETENTION_JOB_TYPE,
  AnalyticsDailyAggregationService,
  AnalyticsIngestService,
  AnalyticsRetentionService,
  createAnalyticsDailyAggregateHandler,
  createAnalyticsRetentionHandler,
} from '@ktt/domain-analytics';

export interface AnalyticsUseCases {
  ingest: AnalyticsIngestService;
  aggregation: AnalyticsDailyAggregationService;
  retention: AnalyticsRetentionService;
  worker: JobWorker;
}

export function buildAnalyticsUseCases(input: {
  repositories: Repositories;
  /** P2-24：埋点保留天数（此前恒定使用领域常量 365，配置项形同虚设）。 */
  retentionDays?: number;
}): AnalyticsUseCases {
  const { repositories } = input;
  const ingest = new AnalyticsIngestService({ events: repositories.analyticsEvents });
  const aggregation = new AnalyticsDailyAggregationService({
    source: repositories.analyticsEvents,
    metrics: repositories.analyticsDailyMetrics,
  });
  const retention = new AnalyticsRetentionService({
    source: repositories.analyticsEvents,
    clock: systemClock,
    ...(input.retentionDays !== undefined ? { retentionDays: input.retentionDays } : {}),
  });
  const worker = new JobWorker({
    queue: repositories.jobs,
    workerId: 'ktt-analytics-worker',
    handlers: {
      [ANALYTICS_DAILY_AGGREGATE_JOB_TYPE]: createAnalyticsDailyAggregateHandler(aggregation),
      [ANALYTICS_RETENTION_JOB_TYPE]: createAnalyticsRetentionHandler(retention),
    },
    clock: systemClock,
  });
  return { ingest, aggregation, retention, worker };
}
