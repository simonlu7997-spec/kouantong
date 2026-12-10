/**
 * @ktt/domain-shopping / ports —— 购物代搜领域 Port（ARCH_SPEC §4.3 规则 4/5）
 * 领域包不导入 Kysely / pg / SQL；仓储实现位于 @ktt/db。
 * 与商品检索（Task 15）通过 CatalogSearchPort 对接；跨域商品池不直接读表。
 */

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
export type SearchMode = 'vector' | 'keyword' | 'official_api';

export interface ClockPort {
  now(): Date;
}

export interface IdGeneratorPort {
  next(): string;
}

export const systemClock: ClockPort = { now: () => new Date() };

export interface AuditLogWrite {
  actorType: 'staff' | 'visitor' | 'system';
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  ipHash: string | null;
  beforeData: unknown;
  afterData: unknown;
}

export interface AuditRepositoryPort {
  append(entry: AuditLogWrite): Promise<void>;
}

// ── 商品检索对接（Task 15）─────────────────────────────────────────────────

export interface CatalogSearchItem {
  productId: string;
  title: string;
  score: number;
  matchLayer: SearchMode;
  sourcePlatform: string;
  sourceUrl: string;
  imageUrl: string | null;
  minPriceFen: number | null;
  maxPriceFen: number | null;
  currency: string;
  sellerName: string | null;
}

export interface CatalogSearchResult {
  mode: SearchMode;
  items: CatalogSearchItem[];
  vectorAvailable: boolean;
}

/** 只读商品检索能力；实现由 apps/api 装配 CatalogSearchService（Task 15）。 */
export interface CatalogSearchPort {
  search(input: { query: string; locale: AppLocale; limit: number }): Promise<CatalogSearchResult>;
}

// ── 跨域商家目录（校验履约商家，不读对方表）───────────────────────────────

export interface FulfillerMerchantRecord {
  id: string;
  category: string;
  status: string;
  alipayAccountRef: string | null;
  /** 能力标记：含 internal:dispatchable 的宾馆也可接代搜派单。 */
  featureTags: string[];
  /** 供用户端选择派单商家时展示。 */
  displayName: string;
  addressText: string;
}

export interface MerchantDirectoryPort {
  findById(id: string): Promise<FulfillerMerchantRecord | null>;
  listActiveFulfillers(limit: number): Promise<FulfillerMerchantRecord[]>;
}

// ── 记录 ────────────────────────────────────────────────────────────────────

export interface ShoppingRequestRecord {
  id: string;
  requestNo: string;
  /** 该需求已生成的订单 id（未建单为 null/缺省）；用于列表跳订单详情。 */
  orderId?: string | null;
  visitorId: string;
  conversationId: string | null;
  locale: AppLocale;
  originalText: string;
  normalizedZh: string | null;
  specifications: Record<string, unknown>;
  budgetMinFen: number | null;
  budgetMaxFen: number | null;
  neededBy: string | null;
  status: ShoppingRequestStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface ShoppingRequestCreateInput {
  requestNo: string;
  visitorId: string;
  conversationId: string | null;
  locale: AppLocale;
  originalText: string;
  normalizedZh: string | null;
  specifications: Record<string, unknown>;
  budgetMinFen: number | null;
  budgetMaxFen: number | null;
  neededBy: string | null;
  status: ShoppingRequestStatus;
}

export interface ShoppingQuoteRecord {
  id: string;
  shoppingRequestId: string;
  productId: string | null;
  sourceSnapshot: Record<string, unknown>;
  itemPriceFen: number;
  estimatedShippingFen: number;
  serviceFeeRate: number;
  serviceFeeFen: number;
  totalFen: number;
  expiresAt: Date;
  rank: number;
  selectedAt: Date | null;
  createdAt: Date;
}

export interface ShoppingQuoteCreateInput {
  productId: string | null;
  sourceSnapshot: Record<string, unknown>;
  itemPriceFen: number;
  estimatedShippingFen: number;
  serviceFeeRate: number;
  serviceFeeFen: number;
  totalFen: number;
  expiresAt: Date;
  rank: number;
}

export interface ShoppingOrderRecord {
  id: string;
  orderNo: string;
  shoppingRequestId: string;
  shoppingQuoteId: string;
  visitorId: string;
  fulfillerMerchantId: string | null;
  goodsAmountFen: number;
  shippingAmountFen: number;
  serviceFeeFen: number;
  platformFeeFen: number;
  fulfillerFeeFen: number;
  totalPayableFen: number;
  paymentMode: PaymentMode;
  /** 商品联盟推广链接（代购商按此链接下单才可能返点）。 */
  sourceUrl: string | null;
  /** 代购商是否已通过该链接成交（人工确认，用于返点对账）。 */
  sourceLinkUsed: boolean;
  /** 提货码（8 位，服务端生成，唯一）。 */
  pickupCode: string | null;
  /** 核销时间；NULL = 未核销。 */
  pickupRedeemedAt: Date | null;
  /** 核销操作人（员工 id）。 */
  pickupRedeemedBy: string | null;
  externalPurchaseNo: string | null;
  status: ShoppingOrderStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ShoppingOrderCreateInput {
  orderNo: string;
  shoppingRequestId: string;
  shoppingQuoteId: string;
  visitorId: string;
  fulfillerMerchantId: string | null;
  goodsAmountFen: number;
  shippingAmountFen: number;
  serviceFeeFen: number;
  platformFeeFen: number;
  fulfillerFeeFen: number;
  totalPayableFen: number;
  paymentMode: PaymentMode;
  sourceUrl?: string | null;
  pickupCode?: string | null;
  status: ShoppingOrderStatus;
}

export interface ShoppingOrderUpdateInput {
  id: string;
  expectedVersion: number;
  fromStatuses: ShoppingOrderStatus[];
  status: ShoppingOrderStatus;
  patch?: {
    externalPurchaseNo?: string | null;
    /** 运营派单时同步落库：订单归属的履约商家。 */
    fulfillerMerchantId?: string | null;
    /** 派单时按商家是否绑定支付宝账号重算支付模式（alipay_split / merchant_direct）。 */
    paymentMode?: PaymentMode;
  };
  at: Date;
}

export interface DispatchTaskRecord {
  id: string;
  shoppingOrderId: string;
  assignedMerchantId: string | null;
  assignedStaffUserId: string | null;
  status: DispatchStatus;
  rejectionReason: string | null;
  dueAt: Date | null;
  acceptedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DispatchTaskCreateInput {
  shoppingOrderId: string;
  assignedMerchantId: string | null;
  assignedStaffUserId: string | null;
  status: DispatchStatus;
  dueAt: Date | null;
}

export interface DispatchTaskUpdateInput {
  id: string;
  fromStatuses: DispatchStatus[];
  status: DispatchStatus;
  patch?: {
    assignedMerchantId?: string | null;
    assignedStaffUserId?: string | null;
    rejectionReason?: string | null;
    acceptedAt?: Date | null;
    completedAt?: Date | null;
    dueAt?: Date | null;
  };
  at: Date;
}

// ── 仓储 Port ──────────────────────────────────────────────────────────────

export interface ShoppingRequestRepositoryPort {
  create(input: ShoppingRequestCreateInput): Promise<ShoppingRequestRecord>;
  findById(id: string): Promise<ShoppingRequestRecord | null>;
  /** 按会话查最近一条需求（会话内确认幂等：同一会话同一需求不重复创建）。 */
  findByConversationId(conversationId: string): Promise<ShoppingRequestRecord | null>;
  /** 按访客列出需求（只读状态入口，created_at 倒序游标分页）。 */
  listByVisitor(input: {
    visitorId: string;
    cursor?: string | null;
    pageSize?: number;
  }): Promise<{ items: ShoppingRequestRecord[]; nextCursor: string | null }>;
  updateStatus(input: {
    id: string;
    fromStatuses: ShoppingRequestStatus[];
    status: ShoppingRequestStatus;
    at: Date;
  }): Promise<ShoppingRequestRecord | null>;
}

export interface ShoppingQuoteRepositoryPort {
  clearUnselected(shoppingRequestId: string): Promise<number>;
  insertMany(shoppingRequestId: string, quotes: ShoppingQuoteCreateInput[]): Promise<ShoppingQuoteRecord[]>;
  listByRequest(shoppingRequestId: string): Promise<ShoppingQuoteRecord[]>;
  findById(id: string): Promise<ShoppingQuoteRecord | null>;
  markSelected(id: string, at: Date): Promise<ShoppingQuoteRecord | null>;
}

export interface ShoppingOrderRepositoryPort {
  create(input: ShoppingOrderCreateInput): Promise<ShoppingOrderRecord>;
  findById(id: string): Promise<ShoppingOrderRecord | null>;
  findByRequestId(shoppingRequestId: string): Promise<ShoppingOrderRecord | null>;
  /** 代购商确认是否已按联盟链接下单（人工标记，用于返点对账）。 */
  setSourceLinkUsed(id: string, used: boolean): Promise<ShoppingOrderRecord | null>;
  /** 核销提货码：仅当尚未核销时生效（返回 null 表示已核销或不存在）。 */
  redeemPickupCode(id: string, staffUserId: string, at: Date): Promise<ShoppingOrderRecord | null>;
  updateStatusOptimistic(input: ShoppingOrderUpdateInput): Promise<ShoppingOrderRecord | null>;
}

export interface DispatchTaskRepositoryPort {
  create(input: DispatchTaskCreateInput): Promise<DispatchTaskRecord>;
  findById(id: string): Promise<DispatchTaskRecord | null>;
  findByOrderId(shoppingOrderId: string): Promise<DispatchTaskRecord | null>;
  listByMerchant(filter: {
    merchantId: string;
    statuses?: DispatchStatus[];
    cursor?: string | null;
    pageSize?: number;
  }): Promise<{ items: DispatchTaskRecord[]; nextCursor: string | null }>;
  updateOptimistic(input: DispatchTaskUpdateInput): Promise<DispatchTaskRecord | null>;
}
