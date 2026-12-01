/**
 * @ktt/db / repositories / payment —— 支付单与分账的 Kysely 实现。
 * 本文件不导入任何领域包：以结构化类型满足 @ktt/domain-payment 的 Port（ARCH_SPEC §4.3 规则 4）。
 *
 * 幂等关键：payment_transactions 无 version 列，因此状态迁移使用“WHERE status IN (fromStatuses)”
 * 的条件 UPDATE —— 并发重复通知只有一个能命中，其余读到 0 行后按幂等处理。
 */
import { sql } from 'kysely';
import { toJsonObject, toDate } from '../records.ts';
import { runTransactionally } from '../transaction.ts';
import type { DbExecutor } from './staff.ts';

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

type PaymentRow = {
  id: string;
  payment_no: string;
  purpose: PaymentPurpose;
  business_order_id: string;
  payer_visitor_id: string;
  payee_merchant_id: string;
  provider: 'alipay';
  provider_trade_no: string | null;
  amount_fen: string | number;
  currency: string;
  status: PaymentStatus;
  idempotency_key: string;
  provider_payload: unknown;
  paid_at: Date | string | null;
  created_at: Date;
  updated_at: Date;
};

type SplitRow = {
  id: string;
  payment_transaction_id: string;
  recipient_type: SplitRecipientType;
  recipient_account_ref: string;
  amount_fen: string | number;
  status: SplitStatus;
  provider_split_no: string | null;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
};

function mapPayment(row: PaymentRow): PaymentTransactionRecord {
  return {
    id: row.id,
    paymentNo: row.payment_no,
    purpose: row.purpose,
    businessOrderId: row.business_order_id,
    payerVisitorId: row.payer_visitor_id,
    payeeMerchantId: row.payee_merchant_id,
    provider: row.provider,
    providerTradeNo: row.provider_trade_no,
    amountFen: Number(row.amount_fen),
    currency: row.currency,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    providerPayload: toJsonObject(row.provider_payload),
    paidAt: toDate(row.paid_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSplit(row: SplitRow): PaymentSplitRecord {
  return {
    id: row.id,
    paymentTransactionId: row.payment_transaction_id,
    recipientType: row.recipient_type,
    recipientAccountRef: row.recipient_account_ref,
    amountFen: Number(row.amount_fen),
    status: row.status,
    providerSplitNo: row.provider_split_no,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class KyselyPaymentTransactionRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: PaymentTransactionCreateInput): Promise<PaymentTransactionRecord> {
    const row = await this.db
      .insertInto('payment_transactions')
      .values({
        payment_no: input.paymentNo,
        purpose: input.purpose,
        business_order_id: input.businessOrderId,
        payer_visitor_id: input.payerVisitorId,
        payee_merchant_id: input.payeeMerchantId,
        provider: input.provider,
        provider_trade_no: input.providerTradeNo,
        amount_fen: input.amountFen,
        currency: input.currency,
        status: input.status,
        idempotency_key: input.idempotencyKey,
        provider_payload: input.providerPayload,
        paid_at: input.paidAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapPayment(row as unknown as PaymentRow);
  }

  /**
   * 事务性预留支付意图（P1-2）：数据库层互斥（pg_advisory_xact_lock）串行化同一业务单的预留，
   * 再以 idempotency_key 唯一约束兜底；先本地落库（不带 clientParams 的占位记录），后调用上游。
   * 并发不同幂等键只会有一次 created=true，其余命中同一 active 记录。
   */
  async reserveIntent(input: PaymentTransactionReserveInput): Promise<{ record: PaymentTransactionRecord; created: boolean }> {
    const lockKey = 'ktt:payment-intent:' + input.purpose + ':' + input.businessOrderId;
    return runTransactionally(this.db, async (tx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`.execute(tx as never);
      const active = await tx
        .selectFrom('payment_transactions')
        .selectAll()
        .where('purpose', '=', input.purpose)
        .where('business_order_id', '=', input.businessOrderId)
        .where('status', 'in', ['created', 'pending'])
        .orderBy('created_at', 'desc')
        .executeTakeFirst();
      if (active) return { record: mapPayment(active as unknown as PaymentRow), created: false };
      const byKey = await tx
        .selectFrom('payment_transactions')
        .selectAll()
        .where('idempotency_key', '=', input.idempotencyKey)
        .executeTakeFirst();
      if (byKey) return { record: mapPayment(byKey as unknown as PaymentRow), created: false };
      const inserted = await tx
        .insertInto('payment_transactions')
        .values({
          payment_no: input.paymentNo,
          purpose: input.purpose,
          business_order_id: input.businessOrderId,
          payer_visitor_id: input.payerVisitorId,
          payee_merchant_id: input.payeeMerchantId,
          provider: 'alipay',
          provider_trade_no: null,
          amount_fen: input.amountFen,
          currency: input.currency,
          status: 'created',
          idempotency_key: input.idempotencyKey,
          provider_payload: input.providerPayload,
          paid_at: null,
        })
        .onConflict((oc) => oc.column('idempotency_key').doNothing())
        .returningAll()
        .executeTakeFirst();
      if (inserted) return { record: mapPayment(inserted as unknown as PaymentRow), created: true };
      const raced = await tx
        .selectFrom('payment_transactions')
        .selectAll()
        .where('idempotency_key', '=', input.idempotencyKey)
        .executeTakeFirstOrThrow();
      return { record: mapPayment(raced as unknown as PaymentRow), created: false };
    });
  }

  /** 上游 createTrade 成功（或补偿重放）后条件更新占位记录。 */
  async completeIntent(input: PaymentTransactionCompleteInput): Promise<PaymentTransactionRecord | null> {
    const row = await this.db
      .updateTable('payment_transactions')
      .set({
        status: 'created',
        provider_trade_no: input.providerTradeNo,
        provider_payload: input.providerPayload,
        updated_at: input.at,
      })
      .where('id', '=', input.id)
      .where('status', 'in', input.fromStatuses)
      .returningAll()
      .executeTakeFirst();
    return row ? mapPayment(row as unknown as PaymentRow) : null;
  }

  async findById(id: string): Promise<PaymentTransactionRecord | null> {
    const row = await this.db.selectFrom('payment_transactions').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? mapPayment(row as unknown as PaymentRow) : null;
  }

  async findByPaymentNo(paymentNo: string): Promise<PaymentTransactionRecord | null> {
    const row = await this.db
      .selectFrom('payment_transactions')
      .selectAll()
      .where('payment_no', '=', paymentNo)
      .executeTakeFirst();
    return row ? mapPayment(row as unknown as PaymentRow) : null;
  }

  async findByProviderTradeNo(providerTradeNo: string): Promise<PaymentTransactionRecord | null> {
    const row = await this.db
      .selectFrom('payment_transactions')
      .selectAll()
      .where('provider_trade_no', '=', providerTradeNo)
      .executeTakeFirst();
    return row ? mapPayment(row as unknown as PaymentRow) : null;
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<PaymentTransactionRecord | null> {
    const row = await this.db
      .selectFrom('payment_transactions')
      .selectAll()
      .where('idempotency_key', '=', idempotencyKey)
      .executeTakeFirst();
    return row ? mapPayment(row as unknown as PaymentRow) : null;
  }

  async listByBusinessOrder(purpose: PaymentPurpose, businessOrderId: string): Promise<PaymentTransactionRecord[]> {
    const rows = await this.db
      .selectFrom('payment_transactions')
      .selectAll()
      .where('purpose', '=', purpose)
      .where('business_order_id', '=', businessOrderId)
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map((row) => mapPayment(row as unknown as PaymentRow));
  }

  async listForReconciliation(filter: PaymentTransactionListFilter): Promise<PaymentTransactionRecord[]> {
    const limit = Math.min(Math.max(filter.limit ?? 200, 1), 1000);
    let query = this.db.selectFrom('payment_transactions').selectAll();
    if (filter.purpose !== undefined) query = query.where('purpose', '=', filter.purpose);
    if (filter.businessOrderId !== undefined) query = query.where('business_order_id', '=', filter.businessOrderId);
    if (filter.paymentNos && filter.paymentNos.length > 0) query = query.where('payment_no', 'in', filter.paymentNos);
    if (filter.statuses && filter.statuses.length > 0) query = query.where('status', 'in', filter.statuses);
    const rows = await query.orderBy('created_at', 'desc').limit(limit).execute();
    return rows.map((row) => mapPayment(row as unknown as PaymentRow));
  }

  async updateStatusConditional(input: PaymentTransactionStatusUpdate): Promise<PaymentTransactionRecord | null> {
    const row = await this.db
      .updateTable('payment_transactions')
      .set({
        status: input.status,
        updated_at: input.at,
        ...(input.providerTradeNo !== undefined ? { provider_trade_no: input.providerTradeNo } : {}),
        ...(input.providerPayload !== undefined ? { provider_payload: input.providerPayload } : {}),
        ...(input.paidAt !== undefined ? { paid_at: input.paidAt } : {}),
      })
      .where('id', '=', input.id)
      .where('status', 'in', input.fromStatuses)
      .returningAll()
      .executeTakeFirst();
    return row ? mapPayment(row as unknown as PaymentRow) : null;
  }
}

export class KyselyPaymentSplitRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  /**
   * 批量建分账行（P0-2）：幂等写入。
   * 唯一索引 uq_payment_splits_recipient 兜底；冲突行不插入也不报错，
   * 调用方随后应 listByPaymentId 取全量（本方法只返回本次真正插入的行）。
   */
  async createMany(inputs: PaymentSplitCreateInput[]): Promise<PaymentSplitRecord[]> {
    if (inputs.length === 0) return [];
    const rows = await this.db
      .insertInto('payment_splits')
      .values(
        inputs.map((input) => ({
          payment_transaction_id: input.paymentTransactionId,
          recipient_type: input.recipientType,
          recipient_account_ref: input.recipientAccountRef,
          amount_fen: input.amountFen,
          status: input.status,
        })),
      )
      .onConflict((oc) => oc.doNothing())
      .returningAll()
      .execute();
    return rows.map((row) => mapSplit(row as unknown as SplitRow));
  }

  async listByPaymentId(paymentTransactionId: string): Promise<PaymentSplitRecord[]> {
    const rows = await this.db
      .selectFrom('payment_splits')
      .selectAll()
      .where('payment_transaction_id', '=', paymentTransactionId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map((row) => mapSplit(row as unknown as SplitRow));
  }

  async findById(id: string): Promise<PaymentSplitRecord | null> {
    const row = await this.db.selectFrom('payment_splits').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? mapSplit(row as unknown as SplitRow) : null;
  }

  async updateStatusConditional(input: PaymentSplitStatusUpdate): Promise<PaymentSplitRecord | null> {
    const row = await this.db
      .updateTable('payment_splits')
      .set({
        status: input.status,
        updated_at: input.at,
        ...(input.providerSplitNo !== undefined ? { provider_split_no: input.providerSplitNo } : {}),
        ...(input.failureReason !== undefined ? { failure_reason: input.failureReason } : {}),
      })
      .where('id', '=', input.id)
      .where('status', 'in', input.fromStatuses)
      .returningAll()
      .executeTakeFirst();
    return row ? mapSplit(row as unknown as SplitRow) : null;
  }
}
