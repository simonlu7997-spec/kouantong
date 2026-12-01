/**
 * @ktt/domain-analytics / domain / job-types —— 由本模块注册的 job_queue 任务类型（§4.1 #15）。
 */
export const ANALYTICS_DAILY_AGGREGATE_JOB_TYPE = 'analytics.daily.aggregate';
export const ANALYTICS_RETENTION_JOB_TYPE = 'analytics.retention.purge';

/** 领域层任务处理器签名（与 @ktt/jobs 的 JobHandler 结构兼容，避免反向依赖）。 */
export type AnalyticsJobHandler = (payload: unknown) => Promise<void>;
