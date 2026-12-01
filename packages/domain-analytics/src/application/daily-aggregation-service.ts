/**
 * @ktt/domain-analytics / application / daily-aggregation-service —— 每日聚合（ARCH_SPEC Task 23）。
 *
 * 走既有 job_queue（handler 由 @ktt/jobs 的 JobWorker 消费）；结果落 §6 analytics_daily_metrics。
 * 幂等：同日重复执行写同一组 (metric_date, metric_name, dimensions) → upsert 覆盖，结果一致。
 */
import {
  ANALYTICS_DAILY_AGGREGATE_JOB_TYPE,
  type AnalyticsJobHandler,
} from '../domain/job-types.ts';
import type {
  AnalyticsDailyMetricRow,
  AnalyticsDailyMetricsPort,
  AnalyticsEventRepositoryPort,
} from '../ports/index.ts';

export interface DailyAggregationDeps {
  source: AnalyticsEventRepositoryPort;
  metrics: AnalyticsDailyMetricsPort;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function metric(metricDate: string, metricName: string, metricValue: number): AnalyticsDailyMetricRow {
  return { metricDate, metricName, dimensions: {}, metricValue };
}

export class AnalyticsDailyAggregationService {
  readonly deps: DailyAggregationDeps;

  constructor(deps: DailyAggregationDeps) {
    this.deps = deps;
  }

  /** 聚合单日；返回写入的指标条数。重复执行结果一致（幂等）。 */
  async aggregate(date: string): Promise<{ date: string; metricCount: number }> {
    if (!DATE_PATTERN.test(date)) throw new Error('analytics.daily.aggregate 需要 date=YYYY-MM-DD');
    const snapshot = await this.deps.source.snapshotForDate(date);
    const rows: AnalyticsDailyMetricRow[] = [
      metric(date, 'sessions', snapshot.sessions),
      metric(date, 'visitors', snapshot.visitors),
      metric(date, 'events', snapshot.events),
      metric(date, 'merchant_result_viewed', snapshot.merchantResultViews),
      metric(date, 'funnel_conversation', snapshot.funnel.conversation),
      metric(date, 'funnel_candidates', snapshot.funnel.candidates),
      metric(date, 'funnel_order', snapshot.funnel.order),
      metric(date, 'funnel_payment', snapshot.funnel.payment),
      metric(date, 'orders_hotel', snapshot.orders.hotel),
      metric(date, 'orders_shopping', snapshot.orders.shopping),
      metric(date, 'gmv_fen', snapshot.revenue.gmvFen),
      metric(date, 'commission_fen', snapshot.revenue.commissionFen),
    ];
    await this.deps.metrics.upsertMany(rows);
    return { date, metricCount: rows.length };
  }
}

export function createAnalyticsDailyAggregateHandler(
  service: AnalyticsDailyAggregationService,
): AnalyticsJobHandler {
  return async (payload: unknown): Promise<void> => {
    const date =
      payload !== null && typeof payload === 'object' && typeof (payload as { date?: unknown }).date === 'string'
        ? (payload as { date: string }).date
        : null;
    if (!date || !DATE_PATTERN.test(date)) {
      throw new Error('analytics.daily.aggregate 任务缺少合法 date=YYYY-MM-DD');
    }
    await service.aggregate(date);
  };
}

export interface AnalyticsJobQueuePort {
  enqueue(input: {
    jobType: string;
    payload: unknown;
    runAt?: Date;
    dedupeKey?: string;
    maxAttempts?: number;
    priority?: number;
  }): Promise<string>;
}

/** 入队单日聚合；dedupeKey 保证同一天活跃任务不重复（幂等）。 */
export function enqueueDailyAggregation(
  jobs: AnalyticsJobQueuePort,
  date: string,
  runAt?: Date,
): Promise<string> {
  if (!DATE_PATTERN.test(date)) throw new Error('enqueueDailyAggregation 需要 date=YYYY-MM-DD');
  return jobs.enqueue({
    jobType: ANALYTICS_DAILY_AGGREGATE_JOB_TYPE,
    payload: { date },
    dedupeKey: 'analytics-daily-' + date,
    ...(runAt !== undefined ? { runAt } : {}),
  });
}
