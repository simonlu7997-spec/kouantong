/**
 * @ktt/db / repositories / shopping —— 购物代搜需求、报价、订单与派单的 Kysely 实现（Task 16）。
 * 本文件不导入任何领域包：以结构化类型满足 @ktt/domain-shopping 的 Port（ARCH_SPEC §4.3 规则 4）。
 *
 * 并发与幂等要点：
 * - 一个 shopping_request 仅允许一个 shopping_order：由 shopping_orders.shopping_request_id UNIQUE 保证；
 *   重复 select 命中唯一键后回读既有订单（真正的幂等事实来源）。
 * - 派单接受/拒绝用「状态条件 UPDATE」原子抢占：同一任务并发决策只有一个能改变状态。
 * - 订单履约状态用 version 乐观锁 + fromStatuses 条件，非法迁移由领域层先拒绝。
 */
import { sql } from 'kysely';
// 类型直接取领域定义：db 只做实现，不再维护一份同名副本（§4.3 规则 4 只禁止
// 领域包导入 Kysely，不禁止 db 引用领域类型）。字段一旦漂移，编译期即可发现。
import type {
  DispatchTaskCreateInput,
  DispatchTaskRecord,
  DispatchTaskUpdateInput,
  ShoppingOrderCreateInput,
  ShoppingOrderRecord,
  ShoppingOrderUpdateInput,
  ShoppingQuoteCreateInput,
  ShoppingQuoteRecord,
  ShoppingRequestCreateInput,
  ShoppingRequestRecord,
} from '@ktt/domain-shopping';
import type { DbExecutor } from './staff.ts';
import { toDate, toJsonObject } from '../records.ts';

export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type ShoppingRequestStatus =
  | 'clarifying'
  | 'searching'
  | 'quoted'
  | 'selected'
  | 'dispatched'
  | 'closed'
  | 'cancelled';
export type ShoppingOrderStatus =
  | 'pending_quote'
  | 'pending_payment'
  | 'paid'
  | 'merchant_ordering'
  | 'shipped_to_merchant'
  | 'received_by_merchant'
  | 'ready_for_pickup'
  | 'delivered'
  | 'cancelled'
  | 'refund_pending'
  | 'refunded';
export type DispatchStatus =
  | 'pending'
  | 'assigned'
  | 'accepted'
  | 'rejected'
  | 'in_progress'
  | 'completed'
  | 'cancelled';
export type PaymentMode = 'alipay_split' | 'merchant_direct';

// ── 映射 ────────────────────────────────────────────────────────────────────

function mapRequest(row: {
  order_id?: string | null;
  id: string;
  request_no: string;
  visitor_id: string;
  conversation_id: string | null;
  locale: AppLocale;
  original_text: string;
  normalized_zh: string | null;
  specifications: unknown;
  budget_min_fen: string | null;
  budget_max_fen: string | null;
  needed_by: Date | string | null;
  status: ShoppingRequestStatus;
  created_at: Date;
  updated_at: Date;
}): ShoppingRequestRecord {
  return {
    id: row.id,
    requestNo: row.request_no,
    orderId: row.order_id ?? null,
    visitorId: row.visitor_id,
    conversationId: row.conversation_id,
    locale: row.locale,
    originalText: row.original_text,
    normalizedZh: row.normalized_zh,
    specifications: toJsonObject(row.specifications),
    budgetMinFen: row.budget_min_fen === null ? null : Number(row.budget_min_fen),
    budgetMaxFen: row.budget_max_fen === null ? null : Number(row.budget_max_fen),
    neededBy: dateOnly(row.needed_by),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function dateOnly(value: Date | string | null): string | null {
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function mapQuote(row: {
  id: string;
  shopping_request_id: string;
  product_id: string | null;
  source_snapshot: unknown;
  item_price_fen: string;
  estimated_shipping_fen: string;
  service_fee_rate: string;
  service_fee_fen: string;
  total_fen: string;
  expires_at: Date | string;
  rank: number;
  selected_at: Date | null;
  created_at: Date;
}): ShoppingQuoteRecord {
  return {
    id: row.id,
    shoppingRequestId: row.shopping_request_id,
    productId: row.product_id,
    sourceSnapshot: toJsonObject(row.source_snapshot),
    itemPriceFen: Number(row.item_price_fen),
    estimatedShippingFen: Number(row.estimated_shipping_fen),
    serviceFeeRate: Number(row.service_fee_rate),
    serviceFeeFen: Number(row.service_fee_fen),
    totalFen: Number(row.total_fen),
    expiresAt: toDate(row.expires_at) ?? new Date(row.expires_at),
    rank: row.rank,
    selectedAt: toDate(row.selected_at),
    createdAt: row.created_at,
  };
}

function mapOrder(row: {
  id: string;
  order_no: string;
  shopping_request_id: string;
  shopping_quote_id: string;
  visitor_id: string;
  fulfiller_merchant_id: string | null;
  goods_amount_fen: string;
  shipping_amount_fen: string;
  service_fee_fen: string;
  platform_fee_fen: string;
  fulfiller_fee_fen: string;
  total_payable_fen: string;
  payment_mode: PaymentMode;
  source_url: string | null;
  source_link_used: boolean;
  pickup_code: string | null;
  pickup_redeemed_at: Date | null;
  pickup_redeemed_by: string | null;
  external_purchase_no: string | null;
  status: ShoppingOrderStatus;
  version: number;
  created_at: Date;
  updated_at: Date;
}): ShoppingOrderRecord {
  return {
    id: row.id,
    orderNo: row.order_no,
    shoppingRequestId: row.shopping_request_id,
    shoppingQuoteId: row.shopping_quote_id,
    visitorId: row.visitor_id,
    fulfillerMerchantId: row.fulfiller_merchant_id,
    goodsAmountFen: Number(row.goods_amount_fen),
    shippingAmountFen: Number(row.shipping_amount_fen),
    serviceFeeFen: Number(row.service_fee_fen),
    platformFeeFen: Number(row.platform_fee_fen),
    fulfillerFeeFen: Number(row.fulfiller_fee_fen),
    totalPayableFen: Number(row.total_payable_fen),
    paymentMode: row.payment_mode,
    sourceUrl: row.source_url,
    sourceLinkUsed: row.source_link_used,
    pickupCode: row.pickup_code,
    pickupRedeemedAt: row.pickup_redeemed_at,
    pickupRedeemedBy: row.pickup_redeemed_by,
    externalPurchaseNo: row.external_purchase_no,
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapDispatch(row: {
  id: string;
  shopping_order_id: string;
  assigned_merchant_id: string | null;
  assigned_staff_user_id: string | null;
  status: DispatchStatus;
  rejection_reason: string | null;
  due_at: Date | null;
  accepted_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}): DispatchTaskRecord {
  return {
    id: row.id,
    shoppingOrderId: row.shopping_order_id,
    assignedMerchantId: row.assigned_merchant_id,
    assignedStaffUserId: row.assigned_staff_user_id,
    status: row.status,
    rejectionReason: row.rejection_reason,
    dueAt: toDate(row.due_at),
    acceptedAt: toDate(row.accepted_at),
    completedAt: toDate(row.completed_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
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

// ── 仓储 ────────────────────────────────────────────────────────────────────

export class KyselyShoppingRequestRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: ShoppingRequestCreateInput): Promise<ShoppingRequestRecord> {
    const row = await this.db
      .insertInto('shopping_requests')
      .values({
        request_no: input.requestNo,
        visitor_id: input.visitorId,
        conversation_id: input.conversationId,
        locale: input.locale,
        original_text: input.originalText,
        normalized_zh: input.normalizedZh,
        specifications: input.specifications,
        budget_min_fen: input.budgetMinFen,
        budget_max_fen: input.budgetMaxFen,
        needed_by: input.neededBy,
        status: input.status,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapRequest(row);
  }

  async findById(id: string): Promise<ShoppingRequestRecord | null> {
    const row = await this.db.selectFrom('shopping_requests').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? mapRequest(row) : null;
  }

  /** 按会话回读最近一条需求（会话内确认幂等）。 */
  async findByConversationId(conversationId: string): Promise<ShoppingRequestRecord | null> {
    const row = await this.db
      .selectFrom('shopping_requests')
      .selectAll()
      .where('conversation_id', '=', conversationId)
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    return row ? mapRequest(row) : null;
  }

  /** 按访客列出需求（游标分页，created_at 倒序）。 */
  async listByVisitor(input: {
    visitorId: string;
    cursor?: string | null;
    pageSize?: number;
  }): Promise<{ items: ShoppingRequestRecord[]; nextCursor: string | null }> {
    const pageSize = Math.min(Math.max(input.pageSize ?? 20, 1), 100);
    let query = this.db
      .selectFrom('shopping_requests')
      // 需求列表要能直接进订单详情：一个需求最多一个订单（shopping_request_id 唯一）。
      .leftJoin('shopping_orders', 'shopping_orders.shopping_request_id', 'shopping_requests.id')
      .selectAll('shopping_requests')
      .select('shopping_orders.id as order_id')
      // join 之后必须给列加表前缀：shopping_orders 也有 visitor_id / id / created_at，
      // 否则报 "column reference is ambiguous"，接口直接 500，前端只会看到空列表。
      .where('shopping_requests.visitor_id', '=', input.visitorId)
      .orderBy('shopping_requests.created_at', 'desc')
      .orderBy('shopping_requests.id', 'desc')
      .limit(pageSize + 1);
    if (input.cursor) query = query.where('shopping_requests.id', '<', input.cursor);
    const rows = await query.execute();
    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    const last = page[page.length - 1];
    return {
      // 查询里已把订单 id 选成 order_id，直接交给 mapRequest 读取即可。
      items: page.map(mapRequest),
      nextCursor: hasMore && last ? last.id : null,
    };
  }

  /** 状态条件更新（无 version 列，用 fromStatuses 做 CAS），返回更新后记录或 null。 */
  async updateStatus(input: {
    id: string;
    fromStatuses: ShoppingRequestStatus[];
    status: ShoppingRequestStatus;
    at: Date;
  }): Promise<ShoppingRequestRecord | null> {
    const row = await this.db
      .updateTable('shopping_requests')
      .set({ status: input.status, updated_at: input.at })
      .where('id', '=', input.id)
      .where('status', 'in', input.fromStatuses)
      .returningAll()
      .executeTakeFirst();
    return row ? mapRequest(row) : null;
  }
}

export class KyselyShoppingQuoteRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  /** 清理未选中的旧报价（已选中的报价被订单外键引用，必须保留）。 */
  async clearUnselected(shoppingRequestId: string): Promise<number> {
    const result = await this.db
      .deleteFrom('shopping_quotes')
      .where('shopping_request_id', '=', shoppingRequestId)
      .where('selected_at', 'is', null)
      .executeTakeFirst();
    return Number(result.numDeletedRows ?? 0);
  }

  async insertMany(shoppingRequestId: string, quotes: ShoppingQuoteCreateInput[]): Promise<ShoppingQuoteRecord[]> {
    if (quotes.length === 0) return [];
    const rows = await this.db
      .insertInto('shopping_quotes')
      .values(
        quotes.map((quote) => ({
          shopping_request_id: shoppingRequestId,
          product_id: quote.productId,
          source_snapshot: quote.sourceSnapshot,
          item_price_fen: quote.itemPriceFen,
          estimated_shipping_fen: quote.estimatedShippingFen,
          service_fee_rate: quote.serviceFeeRate,
          service_fee_fen: quote.serviceFeeFen,
          total_fen: quote.totalFen,
          expires_at: quote.expiresAt,
          rank: quote.rank,
        })),
      )
      .returningAll()
      .execute();
    return rows.map(mapQuote);
  }

  async listByRequest(shoppingRequestId: string): Promise<ShoppingQuoteRecord[]> {
    const rows = await this.db
      .selectFrom('shopping_quotes')
      .selectAll()
      .where('shopping_request_id', '=', shoppingRequestId)
      .orderBy('rank')
      .execute();
    return rows.map(mapQuote);
  }

  async findById(id: string): Promise<ShoppingQuoteRecord | null> {
    const row = await this.db.selectFrom('shopping_quotes').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? mapQuote(row) : null;
  }

  /** 标记报价被选中；条件更新，重复调用无副作用。 */
  async markSelected(id: string, at: Date): Promise<ShoppingQuoteRecord | null> {
    const row = await this.db
      .updateTable('shopping_quotes')
      .set({ selected_at: sql<Date>`coalesce(selected_at, ${at})` })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? mapQuote(row) : null;
  }
}

export class KyselyShoppingOrderRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: ShoppingOrderCreateInput): Promise<ShoppingOrderRecord> {
    const row = await this.db
      .insertInto('shopping_orders')
      .values({
        order_no: input.orderNo,
        shopping_request_id: input.shoppingRequestId,
        shopping_quote_id: input.shoppingQuoteId,
        visitor_id: input.visitorId,
        fulfiller_merchant_id: input.fulfillerMerchantId,
        goods_amount_fen: input.goodsAmountFen,
        shipping_amount_fen: input.shippingAmountFen,
        service_fee_fen: input.serviceFeeFen,
        platform_fee_fen: input.platformFeeFen,
        fulfiller_fee_fen: input.fulfillerFeeFen,
        total_payable_fen: input.totalPayableFen,
        payment_mode: input.paymentMode,
        source_url: input.sourceUrl ?? null,
        pickup_code: input.pickupCode ?? null,
        status: input.status,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapOrder(row);
  }

  async findById(id: string): Promise<ShoppingOrderRecord | null> {
    const row = await this.db.selectFrom('shopping_orders').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? mapOrder(row) : null;
  }

  async findByRequestId(shoppingRequestId: string): Promise<ShoppingOrderRecord | null> {
    const row = await this.db
      .selectFrom('shopping_orders')
      .selectAll()
      .where('shopping_request_id', '=', shoppingRequestId)
      .executeTakeFirst();
    return row ? mapOrder(row) : null;
  }

  async listByVisitor(filter: { visitorId: string; cursor?: string | null; pageSize?: number }): Promise<{
    items: ShoppingOrderRecord[];
    nextCursor: string | null;
  }> {
    const pageSize = Math.min(Math.max(filter.pageSize ?? 20, 1), 100);
    const cursor = filter.cursor ? decodeCursor(filter.cursor) : null;
    let query = this.db.selectFrom('shopping_orders').selectAll().where('visitor_id', '=', filter.visitorId);
    if (cursor) {
      query = query.where(sql<boolean>`("shopping_orders"."created_at", "shopping_orders"."id") < (${cursor.at}, ${cursor.id})`);
    }
    const rows = await query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(pageSize + 1).execute();
    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    const last = page[page.length - 1];
    return { items: page.map(mapOrder), nextCursor: hasMore && last ? encodeCursor(last) : null };
  }

  /** 核销提货码：仅首次生效（并发下由 WHERE 条件保证）。 */
  async redeemPickupCode(id: string, staffUserId: string, at: Date): Promise<ShoppingOrderRecord | null> {
    const row = await this.db
      .updateTable('shopping_orders')
      .set({ pickup_redeemed_at: at, pickup_redeemed_by: staffUserId, updated_at: at })
      .where('id', '=', id)
      .where('pickup_redeemed_at', 'is', null)
      .returningAll()
      .executeTakeFirst();
    return row ? mapOrder(row) : null;
  }

  /** 代购商确认「已通过联盟链接下单」：人工标记，用于返点对账。 */
  async setSourceLinkUsed(id: string, used: boolean): Promise<ShoppingOrderRecord | null> {
    const row = await this.db
      .updateTable('shopping_orders')
      .set({ source_link_used: used, updated_at: new Date() })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? mapOrder(row) : null;
  }

  async updateStatusOptimistic(input: ShoppingOrderUpdateInput): Promise<ShoppingOrderRecord | null> {
    const row = await this.db
      .updateTable('shopping_orders')
      .set({
        status: input.status,
        version: sql<number>`version + 1`,
        updated_at: input.at,
        ...(input.patch?.externalPurchaseNo !== undefined
          ? { external_purchase_no: input.patch.externalPurchaseNo }
          : {}),
        ...(input.patch?.fulfillerMerchantId !== undefined
          ? { fulfiller_merchant_id: input.patch.fulfillerMerchantId }
          : {}),
        ...(input.patch?.paymentMode !== undefined ? { payment_mode: input.patch.paymentMode } : {}),
      })
      .where('id', '=', input.id)
      .where('version', '=', input.expectedVersion)
      .where('status', 'in', input.fromStatuses)
      .returningAll()
      .executeTakeFirst();
    return row ? mapOrder(row) : null;
  }

  /** 对账/看板用：按履约商家统计区间内未取消订单数。 */
  async countForMerchant(input: { merchantId: string; from: Date; to: Date }): Promise<number> {
    const row = await this.db
      .selectFrom('shopping_orders')
      .select(sql<string>`count(*)::text`.as('count'))
      .where('fulfiller_merchant_id', '=', input.merchantId)
      .where('status', 'not in', ['cancelled'])
      .where('created_at', '>=', input.from)
      .where('created_at', '<=', input.to)
      .executeTakeFirst();
    return row ? Number(row.count) : 0;
  }
}

export class KyselyDispatchTaskRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: DispatchTaskCreateInput): Promise<DispatchTaskRecord> {
    const row = await this.db
      .insertInto('dispatch_tasks')
      .values({
        shopping_order_id: input.shoppingOrderId,
        assigned_merchant_id: input.assignedMerchantId,
        assigned_staff_user_id: input.assignedStaffUserId,
        status: input.status,
        due_at: input.dueAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapDispatch(row);
  }

  async findById(id: string): Promise<DispatchTaskRecord | null> {
    const row = await this.db.selectFrom('dispatch_tasks').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? mapDispatch(row) : null;
  }

  async findByOrderId(shoppingOrderId: string): Promise<DispatchTaskRecord | null> {
    const row = await this.db
      .selectFrom('dispatch_tasks')
      .selectAll()
      .where('shopping_order_id', '=', shoppingOrderId)
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    return row ? mapDispatch(row) : null;
  }

  async listByMerchant(filter: {
    merchantId: string;
    statuses?: DispatchStatus[];
    cursor?: string | null;
    pageSize?: number;
  }): Promise<{ items: DispatchTaskRecord[]; nextCursor: string | null }> {
    const pageSize = Math.min(Math.max(filter.pageSize ?? 20, 1), 100);
    const cursor = filter.cursor ? decodeCursor(filter.cursor) : null;
    let query = this.db.selectFrom('dispatch_tasks').selectAll().where('assigned_merchant_id', '=', filter.merchantId);
    if (filter.statuses && filter.statuses.length > 0) query = query.where('status', 'in', filter.statuses);
    if (cursor) {
      query = query.where(sql<boolean>`("dispatch_tasks"."created_at", "dispatch_tasks"."id") < (${cursor.at}, ${cursor.id})`);
    }
    const rows = await query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(pageSize + 1).execute();
    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    const last = page[page.length - 1];
    return { items: page.map(mapDispatch), nextCursor: hasMore && last ? encodeCursor(last) : null };
  }

  /** 原子状态迁移：满足 fromStatuses 才更新（并发抢占的唯一事实来源）。 */
  async updateOptimistic(input: DispatchTaskUpdateInput): Promise<DispatchTaskRecord | null> {
    const row = await this.db
      .updateTable('dispatch_tasks')
      .set({
        status: input.status,
        updated_at: input.at,
        ...(input.patch?.assignedMerchantId !== undefined
          ? { assigned_merchant_id: input.patch.assignedMerchantId }
          : {}),
        ...(input.patch?.assignedStaffUserId !== undefined
          ? { assigned_staff_user_id: input.patch.assignedStaffUserId }
          : {}),
        ...(input.patch?.rejectionReason !== undefined ? { rejection_reason: input.patch.rejectionReason } : {}),
        ...(input.patch?.acceptedAt !== undefined ? { accepted_at: input.patch.acceptedAt } : {}),
        ...(input.patch?.completedAt !== undefined ? { completed_at: input.patch.completedAt } : {}),
        ...(input.patch?.dueAt !== undefined ? { due_at: input.patch.dueAt } : {}),
      })
      .where('id', '=', input.id)
      .where('status', 'in', input.fromStatuses)
      .returningAll()
      .executeTakeFirst();
    return row ? mapDispatch(row) : null;
  }
}
