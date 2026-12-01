/**
 * @ktt/db / repositories / lead —— 线索与商家看板聚合的 Kysely 实现（Task 17）。
 * 本文件不导入任何领域包：以结构化类型满足 @ktt/domain-lead 的 Port（ARCH_SPEC §4.3 规则 4）。
 *
 * 看板口径（ARCH_SPEC §1.5 / §7.4）：
 * - views = analytics_events 中 merchant_result_viewed 计数；
 * - leads / effectiveLeads = leads 表区间计数；
 * - orders = 住宿订单（排除 cancelled/expired）+ 代搜订单（排除 cancelled）区间计数；
 * - conversionRate = leads / views（由领域层计算，除数 0 视为 0）。
 */
import { sql } from 'kysely';
import type { DbExecutor } from './staff.ts';
import { toJsonObject } from '../records.ts';

export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type LeadType = 'phone' | 'navigation' | 'detail_view' | 'promotion_click';
export type SourceChannel = 'h5' | 'alipay_mini' | 'admin_assist';

export interface LeadRecord {
  id: string;
  visitorId: string;
  merchantId: string;
  conversationId: string | null;
  leadType: LeadType;
  sourceChannel: SourceChannel;
  effective: boolean | null;
  durationSeconds: number | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface LeadCreateInput {
  visitorId: string;
  merchantId: string;
  conversationId: string | null;
  leadType: LeadType;
  sourceChannel: SourceChannel;
  effective: boolean | null;
  durationSeconds: number | null;
  metadata: Record<string, unknown>;
}

function mapLead(row: {
  id: string;
  visitor_id: string;
  merchant_id: string;
  conversation_id: string | null;
  lead_type: LeadType;
  source_channel: SourceChannel;
  effective: boolean | null;
  duration_seconds: number | null;
  metadata: unknown;
  created_at: Date;
}): LeadRecord {
  return {
    id: row.id,
    visitorId: row.visitor_id,
    merchantId: row.merchant_id,
    conversationId: row.conversation_id,
    leadType: row.lead_type,
    sourceChannel: row.source_channel,
    effective: row.effective,
    durationSeconds: row.duration_seconds,
    metadata: toJsonObject(row.metadata),
    createdAt: row.created_at,
  };
}

function encodeCursor(row: { created_at: Date; id: string }): string {
  return row.created_at.toISOString() + '|' + row.id;
}

function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const index = cursor.lastIndexOf('|');
  if (index <= 0) return null;
  const at = new Date(cursor.slice(0, index));
  const id = cursor.slice(index + 1);
  if (Number.isNaN(at.getTime()) || id.length === 0) return null;
  return { at, id };
}

export class KyselyLeadRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: LeadCreateInput): Promise<LeadRecord> {
    const row = await this.db
      .insertInto('leads')
      .values({
        visitor_id: input.visitorId,
        merchant_id: input.merchantId,
        conversation_id: input.conversationId,
        lead_type: input.leadType,
        source_channel: input.sourceChannel,
        effective: input.effective,
        duration_seconds: input.durationSeconds,
        metadata: input.metadata,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapLead(row);
  }

  async findById(id: string): Promise<LeadRecord | null> {
    const row = await this.db.selectFrom('leads').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? mapLead(row) : null;
  }

  async listByMerchant(filter: {
    merchantId: string;
    from?: Date;
    to?: Date;
    cursor?: string | null;
    pageSize?: number;
  }): Promise<{ items: LeadRecord[]; nextCursor: string | null }> {
    const pageSize = Math.min(Math.max(filter.pageSize ?? 20, 1), 100);
    const cursor = filter.cursor ? decodeCursor(filter.cursor) : null;
    let query = this.db.selectFrom('leads').selectAll().where('merchant_id', '=', filter.merchantId);
    if (filter.from) query = query.where('created_at', '>=', filter.from);
    if (filter.to) query = query.where('created_at', '<=', filter.to);
    if (cursor) {
      query = query.where(sql<boolean>`("leads"."created_at", "leads"."id") < (${cursor.at}, ${cursor.id})`);
    }
    const rows = await query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(pageSize + 1).execute();
    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    const last = page[page.length - 1];
    return { items: page.map(mapLead), nextCursor: hasMore && last ? encodeCursor(last) : null };
  }

  /** 区间线索计数（leads 与有效线索），供商家看板使用。 */
  async summaryByMerchant(input: {
    merchantId: string;
    from: Date;
    to: Date;
  }): Promise<{ leads: number; effectiveLeads: number }> {
    const row = await this.db
      .selectFrom('leads')
      .select([
        sql<string>`count(*)::text`.as('leads'),
        sql<string>`count(*) FILTER (WHERE effective IS TRUE)::text`.as('effective_leads'),
      ])
      .where('merchant_id', '=', input.merchantId)
      .where('created_at', '>=', input.from)
      .where('created_at', '<=', input.to)
      .executeTakeFirst();
    return {
      leads: row ? Number(row.leads) : 0,
      effectiveLeads: row ? Number(row.effective_leads) : 0,
    };
  }
}

export class KyselyMerchantDashboardRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  /** 商家结果曝光数（analytics_events.merchant_result_viewed）。 */
  async countViews(input: { merchantId: string; from: Date; to: Date }): Promise<number> {
    const row = await this.db
      .selectFrom('analytics_events')
      .select(sql<string>`count(*)::text`.as('count'))
      .where('merchant_id', '=', input.merchantId)
      .where('event_name', '=', 'merchant_result_viewed')
      .where('occurred_at', '>=', input.from)
      .where('occurred_at', '<=', input.to)
      .executeTakeFirst();
    return row ? Number(row.count) : 0;
  }

  /** 区间订单数：住宿（非 cancelled/expired）+ 代搜（非 cancelled）。 */
  async countOrders(input: { merchantId: string; from: Date; to: Date }): Promise<number> {
    const hotel = await this.db
      .selectFrom('hotel_orders')
      .select(sql<string>`count(*)::text`.as('count'))
      .where('merchant_id', '=', input.merchantId)
      .where('status', 'not in', ['cancelled', 'expired'])
      .where('created_at', '>=', input.from)
      .where('created_at', '<=', input.to)
      .executeTakeFirst();
    const shopping = await this.db
      .selectFrom('shopping_orders')
      .select(sql<string>`count(*)::text`.as('count'))
      .where('fulfiller_merchant_id', '=', input.merchantId)
      .where('status', 'not in', ['cancelled'])
      .where('created_at', '>=', input.from)
      .where('created_at', '<=', input.to)
      .executeTakeFirst();
    return (hotel ? Number(hotel.count) : 0) + (shopping ? Number(shopping.count) : 0);
  }
}
