/**
 * @ktt/db / repositories / admin —— 运营后台跨商家只读模型（ARCH_SPEC §7.5）。
 * 本文件不导入任何领域包：只做数据读取，不承载领域状态机（状态机在 domain-stay / domain-shopping）。
 * 分页统一使用不透明 offset 游标（与 @ktt/db 的商品列表一致），避免跨表 keyset 复杂度。
 */
import { sql } from 'kysely';
import type { DbExecutor } from './staff.ts';

export interface AdminOrderListItem {
  orderId: string;
  orderNo: string;
  type: 'hotel' | 'shopping';
  merchantId: string | null;
  status: string;
  totalPayableFen: number;
  createdAt: Date;
}

export interface AdminOrderFilter {
  type: 'hotel' | 'shopping';
  status?: string;
  merchantId?: string;
  from?: string;
  to?: string;
  cursor?: string | null;
  pageSize?: number;
}

export interface AdminAuditLogItem {
  auditLogId: string;
  actorType: 'staff' | 'visitor' | 'system';
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  createdAt: Date;
}

export interface AdminAuditLogFilter {
  actorId?: string;
  action?: string;
  resourceType?: string;
  from?: string;
  to?: string;
  cursor?: string | null;
  pageSize?: number;
}

export interface AdminConversationListItem {
  conversationId: string;
  visitorId: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  state: string;
  status: 'active' | 'completed' | 'human_fallback' | 'expired';
  lastIntent: string | null;
  effective: boolean | null;
  startedAt: Date;
}

export interface AdminConversationFilter {
  intent?: string;
  outcome?: 'clarify' | 'choices' | 'fulfilled' | 'fallback' | 'no_result';
  locale?: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  from?: string;
  to?: string;
  cursor?: string | null;
  pageSize?: number;
}

export interface AdminConversationDetail {
  conversation: AdminConversationListItem;
  messages: Array<{
    messageId: string;
    role: 'user' | 'assistant' | 'tool' | 'system';
    contentText: string;
    createdAt: Date;
  }>;
  intentEvents: Array<{
    intent: string;
    confidence: number;
    outcome: 'clarify' | 'choices' | 'fulfilled' | 'fallback' | 'no_result';
    createdAt: Date;
  }>;
  linkedOrders: Array<{ orderId: string; orderNo: string; type: 'hotel' | 'shopping' }>;
}

export interface AdminDispatchTaskItem {
  dispatchTaskId: string;
  shoppingOrderId: string;
  status: 'pending' | 'assigned' | 'accepted' | 'rejected' | 'in_progress' | 'completed' | 'cancelled';
  assignedMerchantId: string | null;
  dueAt: Date | null;
  createdAt: Date;
}

export interface AdminDispatchFilter {
  status?: string;
  merchantId?: string;
  overdueOnly?: boolean;
  cursor?: string | null;
  pageSize?: number;
}

export interface AdminAnalyticsFilter {
  from: string;
  to: string;
  locale?: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  channel?: 'h5' | 'alipay_mini' | 'admin_assist';
  merchantCategory?: 'hotel' | 'restaurant' | 'leisure' | 'shopping_fulfiller';
}

export interface AdminAnalyticsOverview {
  traffic: { visitors: number; sessions: number };
  funnels: Array<{ step: string; count: number; rate: number }>;
  intents: Array<{ intent: string; count: number }>;
  orders: { hotel: number; shopping: number };
  revenue: { gmvFen: number; commissionFen: number; serviceFeeFen: number };
  topMerchants: Array<{ merchantId: string; displayName: string; leads: number }>;
  aggregatedAt: Date;
}

function parseOffset(cursor?: string | null): number {
  if (!cursor) return 0;
  const parsed = Number(cursor);
  if (!Number.isInteger(parsed) || parsed < 0) return 0;
  return parsed;
}

function pageSizeOf(value?: number): number {
  return Math.min(Math.max(value ?? 20, 1), 100);
}

function num(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export class KyselyAdminReadRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async listOrders(filter: AdminOrderFilter): Promise<{ items: AdminOrderListItem[]; nextCursor: string | null }> {
    const pageSize = pageSizeOf(filter.pageSize);
    const offset = parseOffset(filter.cursor);
    if (filter.type === 'hotel') {
      let query = this.db
        .selectFrom('hotel_orders')
        .select(['id', 'order_no', 'merchant_id', 'status', 'total_payable_fen', 'created_at']);
      if (filter.status !== undefined) query = query.where(sql<boolean>`status = ${filter.status}`);
      if (filter.merchantId !== undefined) query = query.where('merchant_id', '=', filter.merchantId);
      if (filter.from !== undefined) query = query.where(sql<boolean>`created_at >= ${filter.from}::date`);
      if (filter.to !== undefined) query = query.where(sql<boolean>`created_at < (${filter.to}::date + interval '1 day')`);
      const rows = await query
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(pageSize + 1)
        .offset(offset)
        .execute();
      const hasMore = rows.length > pageSize;
      const page = rows.slice(0, pageSize);
      return {
        items: page.map((row) => ({
          orderId: row.id,
          orderNo: row.order_no,
          type: 'hotel' as const,
          merchantId: row.merchant_id,
          status: row.status,
          totalPayableFen: num(row.total_payable_fen),
          createdAt: row.created_at,
        })),
        nextCursor: hasMore ? String(offset + pageSize) : null,
      };
    }
    let query = this.db
      .selectFrom('shopping_orders')
      .select(['id', 'order_no', 'fulfiller_merchant_id', 'status', 'total_payable_fen', 'created_at']);
    if (filter.status !== undefined) query = query.where(sql<boolean>`status = ${filter.status}`);
    if (filter.merchantId !== undefined) query = query.where('fulfiller_merchant_id', '=', filter.merchantId);
    if (filter.from !== undefined) query = query.where(sql<boolean>`created_at >= ${filter.from}::date`);
    if (filter.to !== undefined) query = query.where(sql<boolean>`created_at < (${filter.to}::date + interval '1 day')`);
    const rows = await query
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(pageSize + 1)
      .offset(offset)
      .execute();
    const hasMore = rows.length > pageSize;
    const page = rows.slice(0, pageSize);
    return {
      items: page.map((row) => ({
        orderId: row.id,
        orderNo: row.order_no,
        type: 'shopping' as const,
        merchantId: row.fulfiller_merchant_id,
        status: row.status,
        totalPayableFen: num(row.total_payable_fen),
        createdAt: row.created_at,
      })),
      nextCursor: hasMore ? String(offset + pageSize) : null,
    };
  }

  async listDispatchTasks(filter: AdminDispatchFilter): Promise<{ items: AdminDispatchTaskItem[]; nextCursor: string | null }> {
    const pageSize = pageSizeOf(filter.pageSize);
    const offset = parseOffset(filter.cursor);
    let query = this.db
      .selectFrom('dispatch_tasks')
      .select(['id', 'shopping_order_id', 'status', 'assigned_merchant_id', 'due_at', 'created_at']);
    if (filter.status !== undefined) query = query.where(sql<boolean>`status = ${filter.status}`);
    if (filter.merchantId !== undefined) query = query.where('assigned_merchant_id', '=', filter.merchantId);
    if (filter.overdueOnly) {
      query = query.where(
        sql<boolean>`due_at is not null and due_at < now() and status in ('pending', 'assigned', 'accepted', 'in_progress')`,
      );
    }
    const rows = await query
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(pageSize + 1)
      .offset(offset)
      .execute();
    const hasMore = rows.length > pageSize;
    const page = rows.slice(0, pageSize);
    return {
      items: page.map((row) => ({
        dispatchTaskId: row.id,
        shoppingOrderId: row.shopping_order_id,
        status: row.status,
        assignedMerchantId: row.assigned_merchant_id,
        dueAt: row.due_at,
        createdAt: row.created_at,
      })),
      nextCursor: hasMore ? String(offset + pageSize) : null,
    };
  }

  async listConversations(
    filter: AdminConversationFilter,
  ): Promise<{ items: AdminConversationListItem[]; nextCursor: string | null }> {
    const pageSize = pageSizeOf(filter.pageSize);
    const offset = parseOffset(filter.cursor);
    let query = this.db
      .selectFrom('conversations')
      .select(['id', 'visitor_id', 'locale', 'state', 'status', 'current_intent', 'started_at']);
    if (filter.intent !== undefined) query = query.where('current_intent', '=', filter.intent);
    if (filter.locale !== undefined) query = query.where('locale', '=', filter.locale);
    if (filter.from !== undefined) query = query.where(sql<boolean>`started_at >= ${filter.from}::date`);
    if (filter.to !== undefined) query = query.where(sql<boolean>`started_at < (${filter.to}::date + interval '1 day')`);
    if (filter.outcome !== undefined) {
      query = query.where(
        sql<boolean>`exists (select 1 from intent_events ie where ie.conversation_id = conversations.id and ie.outcome = ${filter.outcome})`,
      );
    }
    const rows = await query
      .orderBy('started_at', 'desc')
      .orderBy('id', 'desc')
      .limit(pageSize + 1)
      .offset(offset)
      .execute();
    const hasMore = rows.length > pageSize;
    const page = rows.slice(0, pageSize);
    return {
      items: page.map((row) => ({
        conversationId: row.id,
        visitorId: row.visitor_id,
        locale: row.locale,
        state: row.state,
        status: row.status,
        lastIntent: row.current_intent,
        effective: null,
        startedAt: row.started_at,
      })),
      nextCursor: hasMore ? String(offset + pageSize) : null,
    };
  }

  async getConversationDetail(id: string): Promise<AdminConversationDetail | null> {
    const conversation = await this.db
      .selectFrom('conversations')
      .select(['id', 'visitor_id', 'locale', 'state', 'status', 'current_intent', 'started_at'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!conversation) return null;
    const messages = await this.db
      .selectFrom('conversation_messages')
      .select(['id', 'role', 'content_text', 'created_at'])
      .where('conversation_id', '=', id)
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .limit(200)
      .execute();
    const intentEvents = await this.db
      .selectFrom('intent_events')
      .select(['intent', 'confidence', 'outcome', 'created_at'])
      .where('conversation_id', '=', id)
      .orderBy('created_at', 'asc')
      .limit(200)
      .execute();
    const linkedOrders = await this.db
      .selectFrom('shopping_orders')
      .innerJoin('shopping_requests', 'shopping_requests.id', 'shopping_orders.shopping_request_id')
      .select(['shopping_orders.id as order_id', 'shopping_orders.order_no as order_no'])
      .where('shopping_requests.conversation_id', '=', id)
      .orderBy('shopping_orders.created_at', 'desc')
      .limit(50)
      .execute();
    return {
      conversation: {
        conversationId: conversation.id,
        visitorId: conversation.visitor_id,
        locale: conversation.locale,
        state: conversation.state,
        status: conversation.status,
        lastIntent: conversation.current_intent,
        effective: null,
        startedAt: conversation.started_at,
      },
      messages: messages.map((row) => ({
        messageId: row.id,
        role: row.role,
        contentText: row.content_text,
        createdAt: row.created_at,
      })),
      intentEvents: intentEvents.map((row) => ({
        intent: row.intent,
        confidence: Number(row.confidence),
        outcome: row.outcome,
        createdAt: row.created_at,
      })),
      linkedOrders: linkedOrders.map((row) => ({
        orderId: row.order_id,
        orderNo: row.order_no,
        type: 'shopping' as const,
      })),
    };
  }

  async listAuditLogs(
    filter: AdminAuditLogFilter,
  ): Promise<{ items: AdminAuditLogItem[]; nextCursor: string | null }> {
    const pageSize = pageSizeOf(filter.pageSize);
    const offset = parseOffset(filter.cursor);
    let query = this.db
      .selectFrom('audit_logs')
      .select(['id', 'actor_type', 'actor_id', 'action', 'resource_type', 'resource_id', 'request_id', 'created_at']);
    if (filter.actorId !== undefined) query = query.where('actor_id', '=', filter.actorId);
    if (filter.action !== undefined) query = query.where('action', '=', filter.action);
    if (filter.resourceType !== undefined) query = query.where('resource_type', '=', filter.resourceType);
    if (filter.from !== undefined) query = query.where(sql<boolean>`created_at >= ${filter.from}::date`);
    if (filter.to !== undefined) query = query.where(sql<boolean>`created_at < (${filter.to}::date + interval '1 day')`);
    const rows = await query
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(pageSize + 1)
      .offset(offset)
      .execute();
    const hasMore = rows.length > pageSize;
    const page = rows.slice(0, pageSize);
    return {
      items: page.map((row) => ({
        auditLogId: row.id,
        actorType: row.actor_type,
        actorId: row.actor_id,
        action: row.action,
        resourceType: row.resource_type,
        resourceId: row.resource_id,
        requestId: row.request_id,
        createdAt: row.created_at,
      })),
      nextCursor: hasMore ? String(offset + pageSize) : null,
    };
  }

  async analyticsOverview(filter: AdminAnalyticsFilter): Promise<AdminAnalyticsOverview> {
    // 流量口径：真实埋点 analytics_events（Task 23 起替换临时「会话数当流量」口径）。
    let eventQuery = this.db
      .selectFrom('analytics_events')
      .select([
        sql<string>`count(distinct visitor_id)::text`.as('visitors'),
        sql<string>`count(distinct session_id)::text`.as('sessions'),
      ])
      .where(sql<boolean>`occurred_at >= ${filter.from}::date`)
      .where(sql<boolean>`occurred_at < (${filter.to}::date + interval '1 day')`);
    if (filter.locale !== undefined) eventQuery = eventQuery.where('locale', '=', filter.locale);
    if (filter.channel !== undefined) eventQuery = eventQuery.where('channel', '=', filter.channel);
    const trafficRow = await eventQuery.executeTakeFirst();
    const sessions = num(trafficRow?.sessions);
    const visitors = num(trafficRow?.visitors);

    const ordersRow = await this.db
      .selectFrom('hotel_orders')
      .select([
        sql<string>`count(*) filter (where status not in ('cancelled', 'expired'))::text`.as('hotel_count'),
        sql<string>`coalesce(sum(total_payable_fen) filter (where status not in ('cancelled', 'expired')), 0)::text`.as('hotel_gmv'),
        sql<string>`coalesce(sum(commission_fen) filter (where status not in ('cancelled', 'expired')), 0)::text`.as('hotel_commission'),
      ])
      .where(sql<boolean>`created_at >= ${filter.from}::date`)
      .where(sql<boolean>`created_at < (${filter.to}::date + interval '1 day')`)
      .executeTakeFirst();
    const shoppingRow = await this.db
      .selectFrom('shopping_orders')
      .select([
        sql<string>`count(*) filter (where status not in ('cancelled', 'refunded'))::text`.as('shopping_count'),
        sql<string>`coalesce(sum(total_payable_fen) filter (where status not in ('cancelled', 'refunded')), 0)::text`.as('shopping_gmv'),
        sql<string>`coalesce(sum(platform_fee_fen) filter (where status not in ('cancelled', 'refunded')), 0)::text`.as('shopping_platform'),
        sql<string>`coalesce(sum(service_fee_fen) filter (where status not in ('cancelled', 'refunded')), 0)::text`.as('shopping_service'),
      ])
      .where(sql<boolean>`created_at >= ${filter.from}::date`)
      .where(sql<boolean>`created_at < (${filter.to}::date + interval '1 day')`)
      .executeTakeFirst();

    const hotelOrders = num(ordersRow?.hotel_count);
    const shoppingOrders = num(shoppingRow?.shopping_count);

    // 核心漏斗（§10：对话 → 候选 → 下单 → 支付），按去重 session 计数。
    const funnelSteps = [
      { step: 'conversation', eventName: 'conversation_started' },
      { step: 'candidates', eventName: 'candidates_presented' },
      { step: 'order', eventName: 'order_created' },
      { step: 'payment', eventName: 'payment_succeeded' },
    ] as const;
    const rawFunnel: Array<{ step: string; count: number }> = [];
    for (const entry of funnelSteps) {
      let funnelQuery = this.db
        .selectFrom('analytics_events')
        .select(sql<string>`count(distinct session_id)::text`.as('count'))
        .where('event_name', '=', entry.eventName)
        .where(sql<boolean>`occurred_at >= ${filter.from}::date`)
        .where(sql<boolean>`occurred_at < (${filter.to}::date + interval '1 day')`);
      if (filter.locale !== undefined) funnelQuery = funnelQuery.where('locale', '=', filter.locale);
      if (filter.channel !== undefined) funnelQuery = funnelQuery.where('channel', '=', filter.channel);
      const row = await funnelQuery.executeTakeFirst();
      rawFunnel.push({ step: entry.step, count: num(row?.count) });
    }

    const intentRows = await this.db
      .selectFrom('intent_events')
      .innerJoin('conversations', 'conversations.id', 'intent_events.conversation_id')
      .select(['intent_events.intent as intent', sql<string>`count(*)::text`.as('count')])
      .where(sql<boolean>`conversations.started_at >= ${filter.from}::date`)
      .where(sql<boolean>`conversations.started_at < (${filter.to}::date + interval '1 day')`)
      .groupBy('intent_events.intent')
      .orderBy(sql`count(*)`, 'desc')
      .limit(10)
      .execute();

    let merchantQuery = this.db
      .selectFrom('leads')
      .innerJoin('merchants', 'merchants.id', 'leads.merchant_id')
      .select([
        'merchants.id as merchant_id',
        'merchants.display_name as display_name',
        sql<string>`count(*)::text`.as('leads'),
      ])
      .where(sql<boolean>`leads.created_at >= ${filter.from}::date`)
      .where(sql<boolean>`leads.created_at < (${filter.to}::date + interval '1 day')`);
    if (filter.merchantCategory !== undefined) merchantQuery = merchantQuery.where('merchants.category', '=', filter.merchantCategory);
    const merchantRows = await merchantQuery
      .groupBy(['merchants.id', 'merchants.display_name'])
      .orderBy(sql`count(*)`, 'desc')
      .limit(5)
      .execute();

    const funnelBase = Math.max(rawFunnel[0]?.count ?? 0, 1);
    const funnels = rawFunnel.map((entry) => ({ ...entry, rate: Math.min(entry.count / funnelBase, 1) }));

    return {
      traffic: { visitors, sessions },
      funnels,
      intents: intentRows.map((row) => ({ intent: row.intent, count: num(row.count) })),
      orders: { hotel: hotelOrders, shopping: shoppingOrders },
      revenue: {
        gmvFen: num(ordersRow?.hotel_gmv) + num(shoppingRow?.shopping_gmv),
        commissionFen: num(ordersRow?.hotel_commission) + num(shoppingRow?.shopping_platform),
        serviceFeeFen: num(shoppingRow?.shopping_service),
      },
      topMerchants: merchantRows.map((row) => ({
        merchantId: row.merchant_id,
        displayName: row.display_name,
        leads: num(row.leads),
      })),
      aggregatedAt: new Date(),
    };
  }

  /** 访客会员列表：游客基础信息 + 住宿/代搜订单计数（我的页数据的管理侧对照）。 */
  async listVisitors(filter: { cursor?: string | null; pageSize?: number; q?: string }): Promise<{
    items: Array<{
      visitorId: string;
      locale: string;
      createdAt: Date;
      lastSeenAt: Date;
      hotelOrders: number;
      shoppingOrders: number;
    }>;
    nextCursor: string | null;
  }> {
    const pageSize = pageSizeOf(filter.pageSize);
    const offset = parseOffset(filter.cursor);
    let query = this.db
      .selectFrom('visitors')
      .select(['id', 'preferred_locale', 'created_at', 'last_seen_at']);
    if (filter.q) query = query.where('id', '=', filter.q);
    const rows = await query
      .orderBy('last_seen_at', 'desc')
      .orderBy('id', 'desc')
      .limit(pageSize + 1)
      .offset(offset)
      .execute();
    const hasMore = rows.length > pageSize;
    const page = rows.slice(0, pageSize);
    const ids = page.map((row) => row.id);
    const counts = new Map<string, { hotel: number; shopping: number }>();
    if (ids.length > 0) {
      const hotelRows = await this.db
        .selectFrom('hotel_orders')
        .select((eb) => ['visitor_id', eb.fn.countAll<string>().as('total')])
        .where('visitor_id', 'in', ids)
        .groupBy('visitor_id')
        .execute();
      const shoppingRows = await this.db
        .selectFrom('shopping_orders')
        .select((eb) => ['visitor_id', eb.fn.countAll<string>().as('total')])
        .where('visitor_id', 'in', ids)
        .groupBy('visitor_id')
        .execute();
      for (const id of ids) counts.set(id, { hotel: 0, shopping: 0 });
      for (const row of hotelRows) {
        const entry = counts.get(row.visitor_id);
        if (entry) entry.hotel = num(row.total);
      }
      for (const row of shoppingRows) {
        const entry = counts.get(row.visitor_id);
        if (entry) entry.shopping = num(row.total);
      }
    }
    return {
      items: page.map((row) => ({
        visitorId: row.id,
        locale: row.preferred_locale,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        hotelOrders: counts.get(row.id)?.hotel ?? 0,
        shoppingOrders: counts.get(row.id)?.shopping ?? 0,
      })),
      nextCursor: hasMore ? String(offset + pageSize) : null,
    };
  }

  /**
   * 库存健康（P1-09）：未来 N 天，按商家统计缺行、不可售、超 12h 未更新。
   * 只读聚合，不改库存；缺行意味着用户在该日期根本查不到房。
   */
  async hotelInventoryHealth(days: number): Promise<Array<{
    merchantId: string;
    merchantName: string;
    roomTypeCount: number;
    expectedDays: number;
    missingDays: number;
    unavailableDays: number;
    staleDays: number;
    lastUpdatedAt: Date | null;
  }>> {
    const rows = await sql<{
      merchant_id: string;
      display_name: string;
      room_type_count: number;
      expected_days: number;
      missing_days: number;
      unavailable_days: number;
      stale_days: number;
      last_updated_at: Date | null;
    }>`
      WITH rooms AS (
        SELECT merchant_id, id AS room_type_id
        FROM hotel_room_types
        WHERE status = 'active'
      ),
      span AS (
        SELECT generate_series(
          current_date,
          current_date + (${days} - 1) * interval '1 day',
          interval '1 day'
        )::date AS d
      ),
      expected AS (
        SELECT r.merchant_id, r.room_type_id, s.d FROM rooms r CROSS JOIN span s
      ),
      inv AS (
        SELECT i.room_type_id, i.inventory_date, i.available_rooms, i.closed, i.updated_at
        FROM hotel_room_inventory i
        WHERE i.inventory_date BETWEEN current_date
          AND current_date + (${days} - 1) * interval '1 day'
      )
      SELECT m.id AS merchant_id,
             m.display_name,
             COUNT(DISTINCT e.room_type_id)::int AS room_type_count,
             COUNT(*)::int AS expected_days,
             COUNT(*) FILTER (WHERE inv.room_type_id IS NULL)::int AS missing_days,
             COUNT(*) FILTER (
               WHERE inv.room_type_id IS NOT NULL AND (inv.available_rooms = 0 OR inv.closed)
             )::int AS unavailable_days,
             COUNT(*) FILTER (WHERE inv.updated_at < now() - interval '12 hours')::int AS stale_days,
             MAX(inv.updated_at) AS last_updated_at
      FROM expected e
      JOIN merchants m ON m.id = e.merchant_id
      LEFT JOIN inv ON inv.room_type_id = e.room_type_id AND inv.inventory_date = e.d
      GROUP BY m.id, m.display_name
      ORDER BY missing_days DESC, stale_days DESC, m.display_name
    `.execute(this.db as never);
    return rows.rows.map((row) => ({
      merchantId: row.merchant_id,
      merchantName: row.display_name,
      roomTypeCount: Number(row.room_type_count),
      expectedDays: Number(row.expected_days),
      missingDays: Number(row.missing_days),
      unavailableDays: Number(row.unavailable_days),
      staleDays: Number(row.stale_days),
      lastUpdatedAt: row.last_updated_at,
    }));
  }

  /** 漏斗与运营指标（P1-10）：下单状态分布 + 评价数 + 关键埋点计数。 */
  async hotelFunnelMetrics(input: { from: string; to: string }): Promise<{
    orderStatus: Record<string, number>;
    ordersTotal: number;
    paidOrders: number;
    completedOrders: number;
    reviewCount: number;
    events: Record<string, number>;
  }> {
    const statusRows = await sql<{ status: string; count: string }>`
      SELECT status, COUNT(*)::text AS count
      FROM hotel_orders
      WHERE created_at >= ${input.from}::date
        AND created_at < (${input.to}::date + interval '1 day')
      GROUP BY status
    `.execute(this.db as never);
    const orderStatus: Record<string, number> = {};
    for (const row of statusRows.rows) orderStatus[row.status] = Number(row.count);

    const reviewRows = await sql<{ count: string }>`
      SELECT COUNT(*)::text AS count
      FROM hotel_order_reviews
      WHERE created_at >= ${input.from}::date
        AND created_at < (${input.to}::date + interval '1 day')
    `.execute(this.db as never);

    const eventRows = await sql<{ event_name: string; count: string }>`
      SELECT event_name, COUNT(*)::text AS count
      FROM analytics_events
      WHERE occurred_at >= ${input.from}::date
        AND occurred_at < (${input.to}::date + interval '1 day')
        AND event_name IN ('candidates_presented', 'order_created', 'merchant_view', 'hotel_detail_view')
      GROUP BY event_name
    `.execute(this.db as never);
    const events: Record<string, number> = {};
    for (const row of eventRows.rows) events[row.event_name] = Number(row.count);

    const ordersTotal = Object.values(orderStatus).reduce((sum, value) => sum + value, 0);
    return {
      orderStatus,
      ordersTotal,
      paidOrders:
        (orderStatus.paid ?? 0) +
        (orderStatus.merchant_confirmed ?? 0) +
        (orderStatus.checked_in ?? 0) +
        (orderStatus.completed ?? 0),
      completedOrders: orderStatus.completed ?? 0,
      reviewCount: Number(reviewRows.rows[0]?.count ?? 0),
      events,
    };
  }
}

