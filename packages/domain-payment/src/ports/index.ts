/**
 * @ktt/domain-payment / ports —— 领域定义的支付 Port 与仓储（ARCH_SPEC §7.8 / §4.3 规则 4/5）
 * 领域包不导入任何外部 SDK / Kysely / pg：支付宝协议实现由 packages/adapters 提供。
 */
import type { JobQueuePort } from '@ktt/jobs';

export type Locale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
export type PaymentPurpose = 'hotel_room' | 'shopping_goods_service';
export type PaymentStatus =
  | 'created'
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'closed'
  | 'refund_pending'
  | 'refunded';
export type SplitStatus = 'pending' | 'processing' | 'succeeded' | 'failed' | 'reversed';
export type SplitRecipientType = 'merchant' | 'platform' | 'fulfiller';
export type ProviderMode = 'stub' | 'real';

export interface ClockPort {
  now(): Date;
}
export const systemClock: ClockPort = { now: () => new Date() };

export interface IdGeneratorPort {
  next(): string;
}

/** 分账计划条目（金额拆分在创建支付单时冻结，尾差归主商家）。 */
export interface SplitPlanEntry {
  recipientType: SplitRecipientType;
  recipientAccountRef: string;
  amountFen: number;
}
export interface SplitPlan {
  entries: SplitPlanEntry[];
}

// ── §7.8 PaymentPort 入参/出参 ────────────────────────────────────────────
export interface CreateTradeInput {
  /** 商户订单号（= payment_no）。 */
  outTradeNo: string;
  subject: string;
  amountFen: number;
  buyerId?: string | null;
  returnPath: string;
  notifyUrl?: string | null;
  /**
   * 支付发起方式：jsapi=小程序内（alipay.trade.create，需 buyer_id）；
   * wap=H5 手机网站支付（alipay.trade.wap.pay，返回收银台 URL）。默认 jsapi。
   */
  tradeType?: 'jsapi' | 'wap';
  /** wap 模式下的同步回跳地址；缺省由适配器按 returnPath 拼接。 */
  returnUrl?: string | null;
  expiresAt: Date;
  splitPlan?: SplitPlan | null;
}

export interface TradeStatus {
  outTradeNo: string;
  providerTradeNo: string | null;
  status: 'pending' | 'succeeded' | 'failed' | 'closed' | 'refunded';
  amountFen: number;
  buyerId?: string | null;
  sellerId?: string | null;
  rawPayload?: unknown;
}

export interface RefundInput {
  outTradeNo: string;
  providerTradeNo?: string | null;
  /** 退款请求号（幂等键，同一笔退款重复调用返回同一结果）。 */
  outRequestNo: string;
  refundAmountFen: number;
  totalAmountFen: number;
  reason?: string | null;
}

export interface RefundResult {
  outRequestNo: string;
  providerRefundNo?: string | null;
  status: 'pending' | 'succeeded' | 'failed';
  refundAmountFen: number;
  failureReason?: string | null;
  rawPayload?: unknown;
}

export interface SplitInput {
  outTradeNo: string;
  providerTradeNo?: string | null;
  /** 分账请求号（幂等键）。 */
  outSplitNo: string;
  amountFen: number;
  recipientAccountRef: string;
  recipientType: SplitRecipientType;
}

export interface SplitResult {
  outSplitNo: string;
  providerSplitNo?: string | null;
  status: 'pending' | 'succeeded' | 'failed';
  amountFen: number;
  failureReason?: string | null;
  rawPayload?: unknown;
}

/** 验签通过后的支付宝通知（§7.6：验签失败必须拒绝，不得降级为“信任”）。 */
export interface VerifiedPaymentNotification {
  notifyId: string;
  notifyType: 'payment' | 'refund';
  outTradeNo: string;
  providerTradeNo: string | null;
  tradeStatus: string;
  outRefundNo?: string | null;
  refundStatus?: string | null;
  refundAmountFen?: number | null;
  totalAmountFen: number;
  sellerId: string | null;
  appId: string | null;
  signType: string;
  rawParams: Record<string, string>;
}

/**
 * 外部支付 Port（ARCH_SPEC §7.8，逐方法冻结）。
 * 真实网络调用只存在于 packages/adapters/src/alipay；领域只依赖本接口。
 */
export interface PaymentPort {
  createTrade(input: CreateTradeInput): Promise<{
    /** wap 模式在支付前拿不到支付宝交易号，返回 null，待异步通知回填。 */
    providerTradeNo: string | null;
    clientParams: Record<string, string>;
    expiresAt: string;
  }>;
  queryTrade(providerTradeNo: string): Promise<TradeStatus>;
  refund(input: RefundInput): Promise<RefundResult>;
  createSplit(input: SplitInput): Promise<SplitResult>;
  verifyNotification(rawBody: Buffer, headers: Record<string, string>): VerifiedPaymentNotification;
}

// ── 聚合仓储记录 ──────────────────────────────────────────────────────────
export interface PaymentTransactionRecord {
  id: string;
  paymentNo: string;
  purpose: PaymentPurpose;
  businessOrderId: string;
  payerVisitorId: string;
  payeeMerchantId: string;
  provider: 'alipay';
  providerTradeNo: string | null;
  amountFen: number;
  currency: string;
  status: PaymentStatus;
  idempotencyKey: string;
  providerPayload: Record<string, unknown>;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentTransactionCreateInput {
  paymentNo: string;
  purpose: PaymentPurpose;
  businessOrderId: string;
  payerVisitorId: string;
  payeeMerchantId: string;
  provider: 'alipay';
  providerTradeNo: string | null;
  amountFen: number;
  currency: string;
  status: PaymentStatus;
  idempotencyKey: string;
  providerPayload: Record<string, unknown>;
  paidAt: Date | null;
}

export interface PaymentTransactionStatusUpdate {
  id: string;
  fromStatuses: PaymentStatus[];
  status: PaymentStatus;
  providerTradeNo?: string | null;
  providerPayload?: Record<string, unknown> | null;
  paidAt?: Date | null;
  at: Date;
}

export interface PaymentTransactionListFilter {
  purpose?: PaymentPurpose;
  businessOrderId?: string;
  paymentNos?: string[];
  statuses?: PaymentStatus[];
  limit?: number;
}

export interface PaymentTransactionRepositoryPort {
  create(input: PaymentTransactionCreateInput): Promise<PaymentTransactionRecord>;
  findById(id: string): Promise<PaymentTransactionRecord | null>;
  findByPaymentNo(paymentNo: string): Promise<PaymentTransactionRecord | null>;
  findByProviderTradeNo(providerTradeNo: string): Promise<PaymentTransactionRecord | null>;
  findByIdempotencyKey(idempotencyKey: string): Promise<PaymentTransactionRecord | null>;
  /** 同一业务订单的支付尝试（最多一个成功）。 */
  listByBusinessOrder(purpose: PaymentPurpose, businessOrderId: string): Promise<PaymentTransactionRecord[]>;
  listForReconciliation(filter: PaymentTransactionListFilter): Promise<PaymentTransactionRecord[]>;
  /** 状态条件更新：只有当前状态属于 fromStatuses 时才迁移（重复通知天然幂等）。 */
  updateStatusConditional(input: PaymentTransactionStatusUpdate): Promise<PaymentTransactionRecord | null>;
  /**
   * 事务性预留支付意图（P1-2）：在数据库层串行化“同一业务单只能有一个 active 支付意图”。
   * 实现必须使用数据库级互斥（pg_advisory_xact_lock）+ 唯一约束兜底，不得只靠应用层判断。
   *  - 命中同一业务单的既有 active 意图时返回 { record, created: false }；
   *  - 否则插入一条不带 clientParams 的占位记录并返回 { record, created: true }；
   *  - 与上游 createTrade 的顺序是“先本地持久化，再上游”，调用方完成后条件更新补齐 providerTradeNo/clientParams。
   */
  reserveIntent(input: PaymentTransactionReserveInput): Promise<{ record: PaymentTransactionRecord; created: boolean }>;
  /** 上游 createTrade 成功后条件更新占位记录（补齐 providerTradeNo / clientParams / 到期时间）。 */
  completeIntent(input: PaymentTransactionCompleteInput): Promise<PaymentTransactionRecord | null>;
}

export interface PaymentTransactionReserveInput {
  paymentNo: string;
  purpose: PaymentPurpose;
  businessOrderId: string;
  payerVisitorId: string;
  payeeMerchantId: string;
  amountFen: number;
  currency: string;
  idempotencyKey: string;
  providerPayload: Record<string, unknown>;
}

export interface PaymentTransactionCompleteInput {
  id: string;
  fromStatuses: PaymentStatus[];
  providerTradeNo: string | null;
  providerPayload: Record<string, unknown>;
  at: Date;
}

export interface PaymentSplitRecord {
  id: string;
  paymentTransactionId: string;
  recipientType: SplitRecipientType;
  recipientAccountRef: string;
  amountFen: number;
  status: SplitStatus;
  providerSplitNo: string | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentSplitCreateInput {
  paymentTransactionId: string;
  recipientType: SplitRecipientType;
  recipientAccountRef: string;
  amountFen: number;
  status: SplitStatus;
}

export interface PaymentSplitStatusUpdate {
  id: string;
  fromStatuses: SplitStatus[];
  status: SplitStatus;
  providerSplitNo?: string | null;
  failureReason?: string | null;
  at: Date;
}

export interface PaymentSplitRepositoryPort {
  createMany(inputs: PaymentSplitCreateInput[]): Promise<PaymentSplitRecord[]>;
  listByPaymentId(paymentTransactionId: string): Promise<PaymentSplitRecord[]>;
  findById(id: string): Promise<PaymentSplitRecord | null>;
  updateStatusConditional(input: PaymentSplitStatusUpdate): Promise<PaymentSplitRecord | null>;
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

/**
 * 跨域结算 Port（ARCH_SPEC §4.3 规则 3：跨域调用只能通过导出的 Application Service）。
 * 支付域不直接读写住宿/代搜订单表；由 apps/api 装配层把住宿/代搜用例注入。
 */
export interface BusinessOrderSettlementPort {
  markPaid(input: {
    purpose: PaymentPurpose;
    businessOrderId: string;
    paymentId: string;
    paymentNo: string;
  }): Promise<void>;
  markRefunded(input: {
    purpose: PaymentPurpose;
    businessOrderId: string;
    paymentId: string;
    paymentNo: string;
  }): Promise<void>;
}

/**
 * outbox_events 仓储（ARCH_SPEC §4.3 规则 7 / §6.2 既有表，不新增 DDL）。
 * 跨系统副作用（下游投递、外部通知）必须先与业务写入同事务 append，
 * 再由 outbox 投递器幂等消费，保证进程崩溃后仍能收敛。
 */
export interface OutboxEventRecord {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
  occurredAt: Date;
  publishedAt: Date | null;
  attemptCount: number;
}

export interface OutboxRepositoryPort {
  append(input: { aggregateType: string; aggregateId: string; eventType: string; payload: unknown }): Promise<string>;
  listUnpublished(limit: number): Promise<OutboxEventRecord[]>;
  markPublished(id: string, at: Date): Promise<void>;
  incrementAttempt(id: string): Promise<void>;
  /** 判断某聚合是否已存在指定事件（用于重复回调修复时避免重复追加）。 */
  findLatest(aggregateType: string, aggregateId: string, eventType: string): Promise<OutboxEventRecord | null>;
}

/**
 * 支付域事务边界（P1-1）：把“支付状态迁移 + 业务订单 + 库存 + 待投递 outbox + 审计”
 * 放进同一个数据库事务。装配层（apps/api）用 Kysely 事务构造 scope 内的一整套事务内端口；
 * 领域服务只依赖本接口，不感知 Kysely（ARCH_SPEC §4.3 规则 3/4/7）。
 */
export interface PaymentTransactionScope {
  transactions: PaymentTransactionRepositoryPort;
  splits: PaymentSplitRepositoryPort;
  jobs: JobQueuePort;
  audit: AuditRepositoryPort;
  outbox: OutboxRepositoryPort;
  settlement: BusinessOrderSettlementPort;
}

export interface PaymentUnitOfWorkPort {
  /** 在单个数据库事务内执行 fn；抛错即整体回滚。 */
  run<T>(fn: (scope: PaymentTransactionScope) => Promise<T>): Promise<T>;
}

export type { JobQueuePort };
