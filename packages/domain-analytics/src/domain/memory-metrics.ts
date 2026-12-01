/**
 * @ktt/domain-analytics / domain / memory-metrics —— 记忆（L2 摘要）指标名（§4.1 #13 / 任务 30）。
 *
 * 与既有日聚合指标同构：写入 analytics_daily_metrics（metric_date, metric_name, dimensions）。
 */
export const MEMORY_SUMMARY_GENERATED_METRIC = 'memory_summary_generated';
export const MEMORY_SUMMARY_RETRIEVED_METRIC = 'memory_summary_retrieved';
export const MEMORY_SUMMARY_CLEANED_METRIC = 'memory_summary_cleaned';

export const MEMORY_SUMMARY_METRIC_NAMES = [
  MEMORY_SUMMARY_GENERATED_METRIC,
  MEMORY_SUMMARY_RETRIEVED_METRIC,
  MEMORY_SUMMARY_CLEANED_METRIC,
] as const;

export type MemorySummaryMetricName = (typeof MEMORY_SUMMARY_METRIC_NAMES)[number];
