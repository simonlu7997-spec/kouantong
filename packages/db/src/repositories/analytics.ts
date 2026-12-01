/**
 * @ktt/db / repositories / analytics —— 埋点事件与日聚合仓储（ARCH_SPEC §4.1 #13 / §6）。
 *
 * 本文件不导入任何领域包：以结构化类型满足 @ktt/domain-analytics 的 Port（ARCH_SPEC §4.3 规则 4）。
 */
import { sql } from 'kysely';
import type { DbExecutor } from './staff.ts';
import { toJsonObject } from '../records.ts';
import type { Json } from '../types.ts';

export type AnalyticsChannel = 'h5' | 'alipay_mini' | 'admin_assist';
export type AnalyticsLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';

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

/** 核心漏斗事件名（与 @ktt/domain-analytics CORE_FUNNEL 对齐）。 */
const FUNNEL_EVENTS = {
  conversation: 'conversation_started',
  candidates: 'candidates_presented',
  order: 'order_created',
  payment: 'payment_succeeded',
} as const;

function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  return Number(value);
}

export class KyselyAnalyticsEventRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  /** 逐条幂等插入：event_id 冲突忽略；返回真实插入行数。 */
  async insertBatch(rows: AnalyticsEventRow[]): Promise<number> {
    if (rows.length === 0) return 0;
    const inserted = await this.db
      .insertInto('analytics_events')
      .values(
        rows.map((row) => ({
          event_id: row.eventId,
          visitor_id: row.visitorId,
          session_id: row.sessionId,
          event_name: row.eventName,
          channel: row.channel,
          locale: row.locale,
          merchant_id: row.merchantId,
          business_order_id: row.businessOrderId,
          properties: row.properties as Json,
          occurred_at: row.occurredAt,
        })),
      )
      .onConflict((oc) => oc.column('event_id').doNothing())
      .returning('id')
      .execute();
    return inserted.length;
  }

  private async funnelCounts(fromIso: string, toIso: string): Promise<AnalyticsFunnelCounts> {
    const entries = Object.entries(FUNNEL_EVENTS) as Array<[keyof AnalyticsFunnelCounts, string]>;
    const counts: AnalyticsFunnelCounts = { conversation: 0, candidates: 0, order: 0, payment: 0 };
    for (const [key, eventName] of entries) {
      const row = await this.db
        .selectFrom('analytics_events')
        .select(sql<string>`count(distinct session_id)::text`.as('count'))
        .where('event_name', '=', eventName)
        .where(sql<boolean>`occurred_at >= ${fromIso}::date`)
        .where(sql<boolean>`occurred_at < (${toIso}::date + interval '1 day')`)
        .executeTakeFirst();
      counts[key] = toNumber(row?.count);
    }
    return counts;
  }

  /** 单日全量快照（日聚合源；date=YYYY-MM-DD，UTC 日界，与运营看板口径一致）。 */
  async snapshotForDate(date: string): Promise<AnalyticsDailySnapshot> {
    const traffic = await this.db
      .selectFrom('analytics_events')
      .select([
        sql<string>`count(distinct visitor_id)::text`.as('visitors'),
        sql<string>`count(distinct session_id)::text`.as('sessions'),
        sql<string>`count(*)::text`.as('events'),
        sql<string>`count(*) filter (where event_name = 'merchant_result_viewed')::text`.as('views'),
      ])
      .where(sql<boolean>`occurred_at >= ${date}::date`)
      .where(sql<boolean>`occurred_at < (${date}::date + interval '1 day')`)
      .executeTakeFirst();

    const funnel = await this.funnelCounts(date, date);

    const orders = await this.db
      .selectFrom('hotel_orders')
      .select([
        sql<string>`count(*) filter (where status not in ('cancelled', 'expired'))::text`.as('hotel_count'),
        sql<string>`coalesce(sum(total_payable_fen) filter (where status not in ('cancelled', 'expired')), 0)::text`.as('hotel_gmv'),
        sql<string>`coalesce(sum(commission_fen) filter (where status not in ('cancelled', 'expired')), 0)::text`.as('hotel_commission'),
      ])
      .where(sql<boolean>`created_at >= ${date}::date`)
      .where(sql<boolean>`created_at < (${date}::date + interval '1 day')`)
      .executeTakeFirst();

    const shopping = await this.db
      .selectFrom('shopping_orders')
      .select([
        sql<string>`count(*) filter (where status not in ('cancelled', 'refunded'))::text`.as('shopping_count'),
        sql<string>`coalesce(sum(total_payable_fen) filter (where status not in ('cancelled', 'refunded')), 0)::text`.as('shopping_gmv'),
        sql<string>`coalesce(sum(platform_fee_fen) filter (where status not in ('cancelled', 'refunded')), 0)::text`.as('shopping_platform'),
      ])
      .where(sql<boolean>`created_at >= ${date}::date`)
      .where(sql<boolean>`created_at < (${date}::date + interval '1 day')`)
      .executeTakeFirst();

    return {
      visitors: toNumber(traffic?.visitors),
      sessions: toNumber(traffic?.sessions),
      events: toNumber(traffic?.events),
      merchantResultViews: toNumber(traffic?.views),
      funnel,
      orders: { hotel: toNumber(orders?.hotel_count), shopping: toNumber(shopping?.shopping_count) },
      revenue: {
        gmvFen: toNumber(orders?.hotel_gmv) + toNumber(shopping?.shopping_gmv),
        commissionFen: toNumber(orders?.hotel_commission) + toNumber(shopping?.shopping_platform),
      },
    };
  }

  /** 数据保留：删除 occurred_at < cutoff 的埋点明细。 */
  async purgeEventsBefore(cutoff: Date): Promise<number> {
    const result = await this.db.deleteFrom('analytics_events').where('occurred_at', '<', cutoff).executeTakeFirst();
    return Number(result.numDeletedRows ?? 0);
  }
}

export class KyselyAnalyticsDailyMetricsRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  /** 幂等 upsert（PK: metric_date, metric_name, dimensions）。 */
  async upsertMany(rows: AnalyticsDailyMetricRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db
      .insertInto('analytics_daily_metrics')
      .values(
        rows.map((row) => ({
          metric_date: row.metricDate,
          metric_name: row.metricName,
          dimensions: (row.dimensions ?? {}) as Json,
          metric_value: row.metricValue,
        })),
      )
      .onConflict((oc) =>
        oc.columns(['metric_date', 'metric_name', 'dimensions']).doUpdateSet({
          metric_value: (eb) => eb.ref('excluded.metric_value'),
          updated_at: new Date(),
        }),
      )
      .execute();
  }

  async listByDate(date: string): Promise<AnalyticsDailyMetricRow[]> {
    const rows = await this.db
      .selectFrom('analytics_daily_metrics')
      .select([
        sql<string>`to_char(metric_date, 'YYYY-MM-DD')`.as('metric_date_str'),
        'metric_name',
        'dimensions',
        'metric_value',
      ])
      .where(sql<boolean>`metric_date = ${date}::date`)
      .orderBy('metric_name', 'asc')
      .execute();
    return rows.map((row) => ({
      metricDate: row.metric_date_str,
      metricName: row.metric_name,
      dimensions: toJsonObject(row.dimensions),
      metricValue: Number(row.metric_value),
    }));
  }
}
