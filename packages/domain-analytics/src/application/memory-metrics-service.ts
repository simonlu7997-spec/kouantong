/**
 * @ktt/domain-analytics / application / memory-metrics-service —— 记忆指标累计与落库（任务 30）。
 *
 * 风格对齐既有日聚合：同一 (metric_date, metric_name, dimensions) 幂等 upsert，重复 flush 结果一致。
 * 计数在进程内按 UTC 日期累计（生成数 / 检索命中数 / 清理数），flush 时整体 upsert。
 */
import {
  MEMORY_SUMMARY_CLEANED_METRIC,
  MEMORY_SUMMARY_GENERATED_METRIC,
  MEMORY_SUMMARY_RETRIEVED_METRIC,
} from '../domain/memory-metrics.ts';
import type { AnalyticsDailyMetricRow, AnalyticsDailyMetricsPort } from '../ports/index.ts';

export interface MemoryMetricsClockPort {
  now(): Date;
}

const systemClock: MemoryMetricsClockPort = { now: () => new Date() };

export function utcDateKey(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export interface MemoryMetricsSnapshot {
  generated: number;
  retrieved: number;
  cleaned: number;
}

export class MemoryMetricsService {
  readonly deps: { metrics?: AnalyticsDailyMetricsPort; clock?: MemoryMetricsClockPort };
  private dateKey: string;
  private generated = 0;
  private retrieved = 0;
  private cleaned = 0;

  constructor(deps: { metrics?: AnalyticsDailyMetricsPort; clock?: MemoryMetricsClockPort } = {}) {
    this.deps = deps;
    this.dateKey = utcDateKey((deps.clock ?? systemClock).now());
  }

  recordGeneration(count = 1): void {
    this.generated += Math.max(0, Math.floor(count));
  }

  recordRetrieval(count = 1): void {
    this.retrieved += Math.max(0, Math.floor(count));
  }

  recordCleanup(count = 1): void {
    this.cleaned += Math.max(0, Math.floor(count));
  }

  snapshot(): MemoryMetricsSnapshot {
    return { generated: this.generated, retrieved: this.retrieved, cleaned: this.cleaned };
  }

  /** 幂等落库：按当前 UTC 日期 upsert 累计值（无 metrics 端口时仅保留内存计数）。 */
  async flush(at?: Date): Promise<{ date: string; metricCount: number }> {
    const date = at ? utcDateKey(at) : this.dateKey;
    const rows: AnalyticsDailyMetricRow[] = [
      { metricDate: date, metricName: MEMORY_SUMMARY_GENERATED_METRIC, dimensions: {}, metricValue: this.generated },
      { metricDate: date, metricName: MEMORY_SUMMARY_RETRIEVED_METRIC, dimensions: {}, metricValue: this.retrieved },
      { metricDate: date, metricName: MEMORY_SUMMARY_CLEANED_METRIC, dimensions: {}, metricValue: this.cleaned },
    ];
    if (this.deps.metrics) await this.deps.metrics.upsertMany(rows);
    return { date, metricCount: rows.length };
  }
}
