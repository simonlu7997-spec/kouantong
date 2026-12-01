/**
 * @ktt/domain-stay / ports —— 领域定义的仓储与平台 Port（ARCH_SPEC §4.3 规则 4/5）
 * 领域包不导入 Kysely / pg / SQL；由 @ktt/db 提供结构化实现。
 */

import type { JobQueuePort } from '@ktt/jobs';

export type Locale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type RecordStatus = 'draft' | 'pending_review' | 'active' | 'suspended' | 'archived';
export type HotelOrderStatus =
  | 'pending_inventory'
  | 'pending_payment'
  /** 到店现付：已占房、未支付，等待商家确认（P0-08）。 */
  | 'pending_merchant_confirmation'
  | 'paid'
  | 'merchant_confirmed'
  | 'checked_in'
  | 'completed'
  | 'cancelled'
  | 'refund_pending'
  | 'refunded'
  | 'expired';

export interface RoomTypeTranslation {
  locale: Locale;
  name: string;
  description: string | null;
}

export interface RoomTypeRecord {
  id: string;
  merchantId: string;
  code: string;
  nameZh: string;
  capacity: number;
  bedType: string | null;
  /** Phase 2：床位数（1-8）；null = 未录入，检索时不得推断。 */
  bedCount: number | null;
  basePriceFen: number;
  depositFen: number;
  attributes: Record<string, unknown>;
  status: RecordStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  translations: RoomTypeTranslation[];
}

export interface RoomTypeCreateInput {
  merchantId: string;
  code: string;
  nameZh: string;
  capacity: number;
  bedType?: string | null;
  /** Phase 2：床位数（1-8）；缺省/null = 未录入。 */
  bedCount?: number | null;
  basePriceFen: number;
  depositFen?: number;
  attributes?: Record<string, unknown>;
  status?: RecordStatus;
  translations: RoomTypeTranslation[];
}

export interface InventoryRecord {
  roomTypeId: string;
  /** YYYY-MM-DD */
  inventoryDate: string;
  totalRooms: number;
  availableRooms: number;
  heldRooms: number;
  priceFen: number;
  version: number;
  updatedAt: Date;
  /** 停售：closed=true 时有余量也不可下单（V2 新增）。 */
  closed: boolean;
}

export interface InventoryDayInput {
  date: string;
  totalRooms: number;
  availableRooms: number;
  priceFen: number;
  version?: number;
}

export type InventoryUpsertResult =
  | { ok: true; rows: InventoryRecord[] }
  | { ok: false; reason: 'version_conflict'; date: string; currentVersion: number }
  | { ok: false; reason: 'invalid_availability'; date: string };

export type HoldResult =
  | { ok: true; rows: InventoryRecord[] }
  | { ok: false; reason: 'insufficient' | 'missing_inventory'; dates: string[] };

export interface HotelOrderRecord {
  id: string;
  orderNo: string;
  visitorId: string;
  merchantId: string;
  roomTypeId: string;
  checkInDate: string;
  checkOutDate: string;
  guestCount: number;
  roomCount: number;
  nightlyPriceFen: number;
  roomAmountFen: number;
  depositFen: number;
  commissionRate: number;
  commissionFen: number;
  totalPayableFen: number;
  /** 下单当刻的逐日房价明细；历史订单可能为 null。 */
  priceSnapshot: Array<{ date: string; priceFen: number }> | null;
  status: HotelOrderStatus;
  holdExpiresAt: Date | null;
  contactName: string | null;
  contactPhoneCiphertext: Buffer | null;
  specialRequests: string | null;
  /** V2：价格方案与规则快照；历史订单为 null / legacy。 */
  ratePlanId: string | null;
  paymentMode: RatePlanPaymentMode | null;
  source: 'self' | 'assisted' | 'legacy';
  offerSnapshot: unknown | null;
  cancellationPolicySnapshot: unknown | null;
  arrivalTime: string | null;
  confirmedAt: Date | null;
  checkedOutAt: Date | null;
  merchantConfirmationExpiresAt: Date | null;
  amountDueAtHotelFen: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface HotelOrderCreateInput {
  orderNo: string;
  visitorId: string;
  merchantId: string;
  roomTypeId: string;
  checkInDate: string;
  checkOutDate: string;
  guestCount: number;
  roomCount: number;
  nightlyPriceFen: number;
  roomAmountFen: number;
  depositFen: number;
  commissionRate: number;
  commissionFen: number;
  totalPayableFen: number;
  priceSnapshot?: Array<{ date: string; priceFen: number }> | null;
  status: HotelOrderStatus;
  holdExpiresAt: Date | null;
  contactName: string | null;
  contactPhoneCiphertext: Buffer | null;
  specialRequests: string | null;
  ratePlanId?: string | null;
  paymentMode?: RatePlanPaymentMode | null;
  source?: 'self' | 'assisted' | 'legacy';
  offerSnapshot?: unknown | null;
  cancellationPolicySnapshot?: unknown | null;
  arrivalTime?: string | null;
  merchantConfirmationExpiresAt?: Date | null;
  amountDueAtHotelFen?: number;
}

export interface HotelOrderListFilter {
  visitorId?: string;
  merchantId?: string;
  statuses?: HotelOrderStatus[];
  from?: string;
  to?: string;
  cursor?: string | null;
  pageSize?: number;
}

export interface HotelOrderPage {
  items: HotelOrderRecord[];
  nextCursor: string | null;
}

export interface HotelOrderUpdateInput {
  id: string;
  expectedVersion: number;
  fromStatuses: HotelOrderStatus[];
  status: HotelOrderStatus;
  patch?: {
    holdExpiresAt?: Date | null;
    checkedOutAt?: Date | null;
    contactName?: string | null;
    contactPhoneCiphertext?: Buffer | null;
    specialRequests?: string | null;
  };
  at: Date;
}

export interface RoomTypeRepositoryPort {
  listByMerchant(merchantId: string, options?: { status?: RecordStatus }): Promise<RoomTypeRecord[]>;
  findById(id: string): Promise<RoomTypeRecord | null>;
  create(input: RoomTypeCreateInput): Promise<RoomTypeRecord>;
  setStatus(id: string, status: RecordStatus, at: Date): Promise<RoomTypeRecord | null>;
  upsertTranslations(roomTypeId: string, translations: RoomTypeTranslation[]): Promise<void>;
}

export type RatePlanStatus = 'active' | 'archived';
export type RatePlanMealType = 'none' | 'breakfast';
export type RatePlanCancellationPolicy =
  | 'non_refundable'
  | 'free_before_18_local_day_before'
  | 'manual_review';
export type RatePlanPaymentMode = 'online_split' | 'pay_at_hotel';

export interface RatePlanTranslation {
  locale: Locale;
  name: string;
  cancellationSummary: string | null;
}

/**
 * 价格方案（rate plan）：同一房型下的销售条件（早餐 / 取消 / 支付方式）。
 * 库存仍按 room_type × 日期共享，方案不持有独立库存池。
 */
export interface RatePlanRecord {
  id: string;
  merchantId: string;
  roomTypeId: string;
  code: string;
  status: RatePlanStatus;
  mealType: RatePlanMealType;
  breakfastCount: number;
  cancellationPolicyCode: RatePlanCancellationPolicy;
  paymentMode: RatePlanPaymentMode;
  priceAdjustmentFen: number;
  minNights: number;
  maxNights: number | null;
  createdAt: Date;
  updatedAt: Date;
  translations: RatePlanTranslation[];
}

export interface RatePlanCreateInput {
  merchantId: string;
  roomTypeId: string;
  code: string;
  mealType?: RatePlanMealType;
  breakfastCount?: number;
  cancellationPolicyCode?: RatePlanCancellationPolicy;
  paymentMode?: RatePlanPaymentMode;
  priceAdjustmentFen?: number;
  minNights?: number;
  maxNights?: number | null;
  translations: RatePlanTranslation[];
}

export interface RatePlanUpdateInput {
  id: string;
  mealType?: RatePlanMealType;
  breakfastCount?: number;
  cancellationPolicyCode?: RatePlanCancellationPolicy;
  paymentMode?: RatePlanPaymentMode;
  priceAdjustmentFen?: number;
  minNights?: number;
  maxNights?: number | null;
  status?: RatePlanStatus;
  translations?: RatePlanTranslation[];
}

export interface HotelOrderReviewRecord {
  id: string;
  orderId: string;
  merchantId: string;
  visitorId: string;
  /** 分项评分：{ overall, cleanliness?, service?, location?, value? }，1–5。 */
  ratings: Record<string, unknown>;
  tags: string[];
  text: string | null;
  status: 'pending' | 'published' | 'hidden';
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface HotelOrderReviewCreateInput {
  orderId: string;
  merchantId: string;
  visitorId: string;
  ratings: Record<string, unknown>;
  tags: string[];
  text?: string | null;
}

export interface HotelOrderReviewSummary {
  reviewCount: number;
  ratingAvg: number | null;
}

export interface HotelOrderReviewRepositoryPort {
  create(input: HotelOrderReviewCreateInput): Promise<HotelOrderReviewRecord>;
  findByOrderId(orderId: string): Promise<HotelOrderReviewRecord | null>;
  findById(id: string): Promise<HotelOrderReviewRecord | null>;
  listByMerchant(input: { merchantId: string; limit: number }): Promise<HotelOrderReviewRecord[]>;
  /** 审核列表（P2-01）：按状态取待审/已发布/已隐藏。 */
  listByStatus(input: { status: 'pending' | 'published' | 'hidden'; limit: number }): Promise<HotelOrderReviewRecord[]>;
  /** 审核处置：发布或隐藏，记录原因与操作人。 */
  moderate(input: {
    id: string;
    status: 'published' | 'hidden';
    reason: string | null;
    staffUserId: string;
  }): Promise<HotelOrderReviewRecord | null>;
  summary(merchantId: string): Promise<HotelOrderReviewSummary>;
}

export interface RatePlanPriceRecord {
  ratePlanId: string;
  date: string;
  adjustmentFen: number;
  closed: boolean;
}

export interface RatePlanPriceInput {
  date: string;
  adjustmentFen: number;
  closed?: boolean;
}

export interface RatePlanRepositoryPort {
  listByMerchant(
    merchantId: string,
    options?: { roomTypeId?: string; status?: RatePlanStatus },
  ): Promise<RatePlanRecord[]>;
  listByRoomType(roomTypeId: string, options?: { status?: RatePlanStatus }): Promise<RatePlanRecord[]>;
  findById(id: string): Promise<RatePlanRecord | null>;
  create(input: RatePlanCreateInput): Promise<RatePlanRecord>;
  update(input: RatePlanUpdateInput): Promise<RatePlanRecord | null>;
  /** 房型归档时联动归档其 active 方案（保留历史引用，不物理删除）。 */
  archiveByRoomType(roomTypeId: string, at: Date): Promise<number>;
  /** 逐日覆盖（P2-02）：节假日差价或关闭售卖。 */
  listPrices(input: { ratePlanId: string; from: string; to: string }): Promise<RatePlanPriceRecord[]>;
  upsertPrices(ratePlanId: string, rows: RatePlanPriceInput[]): Promise<RatePlanPriceRecord[]>;
}

export interface InventoryRepositoryPort {
  listRange(roomTypeId: string, fromDate: string, toDate: string): Promise<InventoryRecord[]>;
  upsertDays(roomTypeId: string, days: InventoryDayInput[], staffUserId: string | null, at: Date): Promise<InventoryUpsertResult>;
  /** 行锁 + 条件更新的库存占用（ARCH_SPEC §6.3 规则 1）。 */
  hold(roomTypeId: string, dates: string[], roomCount: number, at: Date): Promise<HoldResult>;
  release(roomTypeId: string, dates: string[], roomCount: number, at: Date): Promise<number>;
  confirmSale(roomTypeId: string, dates: string[], roomCount: number, at: Date): Promise<number>;
}

export interface HotelOrderRepositoryPort {
  create(input: HotelOrderCreateInput): Promise<HotelOrderRecord>;
  findById(id: string): Promise<HotelOrderRecord | null>;
  findByOrderNo(orderNo: string): Promise<HotelOrderRecord | null>;
  list(filter: HotelOrderListFilter): Promise<HotelOrderPage>;
  updateStatusOptimistic(input: HotelOrderUpdateInput): Promise<HotelOrderRecord | null>;
  /** 以 FOR UPDATE SKIP LOCKED 领取待过期订单（ARCH_SPEC §7.7 超时释放）。 */
  claimExpired(input: { at: Date; limit: number }): Promise<HotelOrderRecord[]>;
  /** 已入住且离店日已过的订单（P2-06 自动完成）。 */
  listCheckedInPastCheckout(input: { at: Date; limit: number }): Promise<HotelOrderRecord[]>;
}

/** 库存占用/释放/售出的应用端口（InventoryService 结构化满足；事务 scope 内由事务实现）。 */
export interface InventoryPort {
  /** 事务内读取逐日房态与价格：避免读价与占房之间被改价。 */
  listRange(input: { merchantId: string; roomTypeId: string; from: string; to: string }): Promise<InventoryRecord[]>;
  hold(input: { roomTypeId: string; dates: string[]; roomCount: number }): Promise<InventoryRecord[]>;
  release(input: { roomTypeId: string; dates: string[]; roomCount: number }): Promise<number>;
  confirmSale(input: { roomTypeId: string; dates: string[]; roomCount: number }): Promise<number>;
}

/**
 * 住宿事务边界（P1-1）：占房 + 建单 + 过期事件入队同一事务；抛错即整体回滚。
 * 装配层（apps/api）用 Kysely 事务构造 scope 内端口，领域服务不感知 Kysely。
 */
export interface HotelOrderTransactionScope {
  orders: HotelOrderRepositoryPort;
  inventory: InventoryPort;
  jobs: JobQueuePort;
  audit: AuditRepositoryPort;
}

export interface HotelOrderUnitOfWorkPort {
  run<T>(fn: (scope: HotelOrderTransactionScope) => Promise<T>): Promise<T>;
}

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

export interface ContactProtectorPort {
  protect(plaintext: string): { ciphertext: Buffer; hash: string };
}

export interface ClockPort {
  now(): Date;
}

export interface IdGeneratorPort {
  next(): string;
}

export const systemClock: ClockPort = { now: () => new Date() };
