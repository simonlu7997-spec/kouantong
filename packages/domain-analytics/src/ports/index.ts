/**
 * @ktt/domain-analytics / ports —— 埋点与报表领域端口（ARCH_SPEC §4.1 #13 / §7.3 §7.5 / §6）。
 *
 * 领域包不导入 Kysely/SQL；数据库实现位于 @ktt/db（ARCH_SPEC §4.3 规则 4）。
 */
export type AnalyticsChannel = 'h5' | 'alipay_mini' | 'admin_assist';
export type AnalyticsLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';

/** POST /events/batch 的单条事件（客户端上报形态，§7.3）。 */
export interface AnalyticsEventInput {
  eventId: string;
  sessionId: string;
  eventName: string;
  occurredAt: string;
  locale?: AnalyticsLocale;
  merchantId?: string;
  businessOrderId?: string;
  properties?: Record<string, unknown>;
}

/** 落库形态：channel 由服务端按鉴权上下文推导（客户端不传，见 §7.3 入参）。 */
export interface AnalyticsEventRow {
  eventId: string;
  visitorId: string | null;
  sessionId: string;
  eventName: string;
  channel: AnalyticsChannel;
  locale: AnalyticsLocale | null;
  merchantId: string | null;
  businessOrderId: string | null;
  properties: Record<string, unknown>;
  occurredAt: Date;
}

export interface AnalyticsIngestResult {
  accepted: number;
  duplicates: number;
  rejected: number;
}

/** 核心漏斗分步计数（对话 → 候选 → 下单 → 支付）。 */
export interface AnalyticsFunnelCounts {
  conversation: number;
  candidates: number;
  order: number;
  payment: number;
}

export interface AnalyticsDailySnapshot {
  visitors: number;
  sessions: number;
  events: number;
  merchantResultViews: number;
  funnel: AnalyticsFunnelCounts;
  orders: { hotel: number; shopping: number };
  revenue: { gmvFen: number; commissionFen: number };
}

export interface AnalyticsDailyMetricRow {
  metricDate: string;
  metricName: string;
  dimensions: Record<string, unknown>;
  metricValue: number;
}

export interface AnalyticsEventRepositoryPort {
  /** 逐条幂等：event_id 唯一冲突时忽略；返回真实插入行数。 */
  insertBatch(rows: AnalyticsEventRow[]): Promise<number>;
  /** 某日全量快照（日聚合源；date=YYYY-MM-DD，UTC 日界）。 */
  snapshotForDate(date: string): Promise<AnalyticsDailySnapshot>;
  /** 数据保留：删除 occurred_at < cutoff 的埋点明细（§2.4：明细 365 天后聚合或删除）。 */
  purgeEventsBefore(cutoff: Date): Promise<number>;
}

export interface AnalyticsDailyMetricsPort {
  /** 幂等 upsert（PK: metric_date, metric_name, dimensions）。 */
  upsertMany(rows: AnalyticsDailyMetricRow[]): Promise<void>;
  listByDate(date: string): Promise<AnalyticsDailyMetricRow[]>;
}

export interface ClockPort {
  now(): Date;
}

export const systemClock: ClockPort = { now: () => new Date() };
