/**
 * @ktt/domain-payment / application / payment-service —— 支付单、回调、分账与退款
 * （ARCH_SPEC Task 11 / §6.3 / §7.3 / §7.6 / §7.7 / §10.5）
 *
 * 关键不变量：
 * - 支付成功唯一事实来源 = 验签通过的支付宝异步通知（§6.3 规则 5），客户端“支付成功”不入账。
 * - 状态迁移一律用 repository 的状态条件更新，重复通知天然幂等（只产生一次迁移）。
 * - 分账任务经 job_queue 去重入队（dedupeKey = paymentId），重复通知只产生一个分账任务。
 * - 分账金额之和必须等于支付金额（尾差归主商家），对账可复核。
 */
import { KttError } from '@ktt/contracts';
import { generatePaymentNo, refundRequestNo } from '../domain/payment-no.ts';
import { assertSplitPlanBalanced, buildSplitPlan, type SplitComputationInput } from '../domain/money.ts';
import {
  assertPaymentTransition,
  isClosedTradeStatus,
  isSuccessfulRefundStatus,
  isSuccessfulTradeStatus,
} from '../domain/payment-status.ts';
import type {
  AuditRepositoryPort,
  BusinessOrderSettlementPort,
  ClockPort,
  IdGeneratorPort,
  JobQueuePort,
  OutboxRepositoryPort,
  PaymentPort,
  PaymentPurpose,
  PaymentSplitRecord,
  PaymentSplitRepositoryPort,
  PaymentTransactionRecord,
  PaymentTransactionRepositoryPort,
  PaymentUnitOfWorkPort,
  SplitPlan,
  VerifiedPaymentNotification,
} from '../ports/index.ts';

export const PAYMENT_SPLIT_JOB_TYPE = 'payment_split';
/** outbox 事件类型：支付成功后的分账投递（跨系统下游副作用）。 */
export const PAYMENT_SPLIT_DISPATCH_EVENT = 'payment.split.dispatch';
export const PAYMENT_OUTBOX_AGGREGATE = 'payment_transaction';
export const DEFAULT_INTENT_TTL_MINUTES = 15;
/** 留存原始通知报文的长度上限（防止异常超大报文入库）。 */
export const RAW_NOTIFICATION_MAX = 20_000;

export interface PaymentServiceDeps {
  transactions: PaymentTransactionRepositoryPort;
  splits: PaymentSplitRepositoryPort;
  provider: PaymentPort;
  settlement: BusinessOrderSettlementPort;
  jobs: JobQueuePort;
  audit: AuditRepositoryPort;
  /** 跨系统副作用 outbox（与业务写入同事务 append，再幂等投递；P1-1）。 */
  outbox: OutboxRepositoryPort;
  /** 事务边界：把支付状态 + 订单 + 库存 + outbox + 审计放进同一数据库事务（P1-1）。 */
  uow: PaymentUnitOfWorkPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  /** 平台收款账户标识（支付宝 pid），分账给平台时使用。 */
  platformAccountRef: string;
  notifyUrl?: string | null;
  intentTtlMinutes?: number;
}

export interface CreatePaymentIntentCommand {
  purpose: PaymentPurpose;
  businessOrderId: string;
  payerVisitorId: string;
  payeeMerchantId: string;
  /** 主商家收款账户（支付宝二级商户号 / pid）。 */
  payeeAccountRef: string;
  amountFen: number;
  subject: string;
  returnPath: string;
  /** jsapi=小程序（默认）；wap=H5 手机网站支付。 */
  tradeType?: 'jsapi' | 'wap';
  idempotencyKey: string;
  /** 平台佣金（分）：优先显式金额；否则用 commissionRate 向下取整。 */
  commissionFen?: number | null;
  commissionRate?: number | null;
  fulfillerFen?: number | null;
  fulfillerAccountRef?: string | null;
}

export interface PaymentIntentResult {
  paymentId: string;
  paymentNo: string;
  status: 'created' | 'reused';
  alipayTradeParams: Record<string, string>;
  expiresAt: string;
}

export interface NotificationResult {
  outcome: 'processed' | 'duplicate' | 'ignored' | 'refunded';
  paymentNo: string;
  paymentStatus: string;
}

export interface RefundCommand {
  paymentNo: string;
  refundAmountFen?: number;
  reason?: string | null;
  outRequestNo?: string | null;
  actorId?: string | null;
  requestId?: string | null;
  ipHash?: string | null;
}

export interface RefundOutcome {
  paymentNo: string;
  status: 'succeeded' | 'pending' | 'already_refunded' | 'failed';
  refundAmountFen: number;
  outRequestNo: string;
  providerRefundNo: string | null;
  failureReason?: string | null;
}

export interface SplitExecutionSummary {
  paymentId: string;
  created: number;
  succeeded: number;
  failed: number;
  skipped: number;
}

interface RefundRecord {
  outRequestNo: string;
  providerRefundNo: string | null;
  refundAmountFen: number;
  status: string;
  at: string;
}

interface StoredPayload {
  plan?: SplitPlan;
  clientParams?: Record<string, string>;
  tradeExpiresAt?: string;
  notifyIds?: string[];
  refunds?: RefundRecord[];
  [key: string]: unknown;
}

function stored(payment: PaymentTransactionRecord): StoredPayload {
  return (payment.providerPayload ?? {}) as StoredPayload;
}

function mergePayload(base: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  const source = base && typeof base === 'object' ? (base as Record<string, unknown>) : {};
  return { ...source, ...patch };
}

function requirePlan(payment: PaymentTransactionRecord): SplitPlan | null {
  const plan = stored(payment).plan;
  if (!plan || !Array.isArray(plan.entries)) return null;
  return plan;
}

export class PaymentService {
  readonly deps: PaymentServiceDeps;

  constructor(deps: PaymentServiceDeps) {
    this.deps = deps;
  }

  private ttlMinutes(): number {
    return this.deps.intentTtlMinutes ?? DEFAULT_INTENT_TTL_MINUTES;
  }

  /** POST /hotel-orders/:id/payment-intents 与 /shopping-orders/:id/payment-intents。 */
  async createPaymentIntent(command: CreatePaymentIntentCommand): Promise<PaymentIntentResult> {
    if (!Number.isInteger(command.amountFen) || command.amountFen <= 0) {
      throw new KttError('KTT_1000', '支付金额必须为正整数分', { amountFen: command.amountFen });
    }

    // 快路径：同一幂等键 → 幂等复用；不同请求体 → KTT_1004。
    const byKey = await this.deps.transactions.findByIdempotencyKey(command.idempotencyKey);
    if (byKey) {
      if (
        byKey.purpose !== command.purpose ||
        byKey.businessOrderId !== command.businessOrderId ||
        byKey.amountFen !== command.amountFen
      ) {
        throw new KttError('KTT_1004', '幂等键冲突：同一幂等键对应了不同的支付请求');
      }
      if (this.isTerminalPayment(byKey)) {
        throw new KttError('KTT_2003', '该业务订单已存在成功支付，不允许重复支付', {
          businessOrderId: command.businessOrderId,
        });
      }
      if (this.hasClientParams(byKey)) return this.reuseIntent(byKey);
      return this.completeIntentWithProvider(byKey, command, null);
    }

    const existing = await this.deps.transactions.listByBusinessOrder(command.purpose, command.businessOrderId);
    const succeeded = existing.find((row) => this.isTerminalPayment(row));
    if (succeeded) {
      throw new KttError('KTT_2003', '该业务订单已存在成功支付，不允许重复支付', {
        businessOrderId: command.businessOrderId,
      });
    }
    const active = existing.find((row) => row.status === 'created' || row.status === 'pending');
    if (active && this.isIntentActive(active)) {
      if (this.hasClientParams(active)) return this.reuseIntent(active);
      // 崩溃/在途遗留的占位意图：先等待并发请求补齐 clientParams，超时才以同一 outTradeNo 补偿重放（上游幂等）。
      const settled = await this.waitForIntentParams(active.id, 2000);
      if (settled && this.isTerminalPayment(settled)) {
        throw new KttError('KTT_2003', '该业务订单已存在成功支付，不允许重复支付', {
          businessOrderId: command.businessOrderId,
        });
      }
      if (settled && this.hasClientParams(settled)) return this.reuseIntent(settled);
      return this.completeIntentWithProvider(settled ?? active, command, null);
    }

    const plan = this.buildPlan(command);
    const now = this.deps.clock.now();
    const paymentNo = generatePaymentNo(command.purpose, now, this.deps.ids.next());

    // P1-2：先事务性预留本地占位记录（数据库层互斥 + 幂等键唯一约束兜底），再调用上游。
    const reserved = await this.deps.transactions.reserveIntent({
      paymentNo,
      purpose: command.purpose,
      businessOrderId: command.businessOrderId,
      payerVisitorId: command.payerVisitorId,
      payeeMerchantId: command.payeeMerchantId,
      amountFen: command.amountFen,
      currency: 'CNY',
      idempotencyKey: command.idempotencyKey,
      providerPayload: { plan, notifyIds: [], refunds: [] },
    });

    if (!reserved.created) {
      if (this.isTerminalPayment(reserved.record)) {
        throw new KttError('KTT_2003', '该业务订单已存在成功支付，不允许重复支付', {
          businessOrderId: command.businessOrderId,
        });
      }
      if (this.hasClientParams(reserved.record)) return this.reuseIntent(reserved.record);
      const settled = await this.waitForIntentParams(reserved.record.id, 2000);
      if (settled && this.hasClientParams(settled)) return this.reuseIntent(settled);
      return this.completeIntentWithProvider(settled ?? reserved.record, command, plan);
    }

    const result = await this.completeIntentWithProvider(reserved.record, command, plan);
    await this.deps.audit.append({
      actorType: 'visitor',
      actorId: command.payerVisitorId,
      action: 'payment.intent.create',
      resourceType: 'payment_transaction',
      resourceId: reserved.record.id,
      requestId: null,
      ipHash: null,
      beforeData: null,
      afterData: { paymentNo: reserved.record.paymentNo, amountFen: reserved.record.amountFen, plan },
    });
    return result;
  }

  /** 依据命令构造并校验分账计划（金额之和必须等于支付金额）。 */
  private buildPlan(command: CreatePaymentIntentCommand): SplitPlan {
    const splitInput: SplitComputationInput = {
      amountFen: command.amountFen,
      merchantAccountRef: command.payeeAccountRef,
      platformAccountRef: this.deps.platformAccountRef,
    };
    if (command.commissionFen !== undefined && command.commissionFen !== null) splitInput.platformFen = command.commissionFen;
    if (command.commissionRate !== undefined && command.commissionRate !== null) splitInput.commissionRate = command.commissionRate;
    if (command.fulfillerFen !== undefined && command.fulfillerFen !== null) splitInput.fulfillerFen = command.fulfillerFen;
    if (command.fulfillerAccountRef !== undefined && command.fulfillerAccountRef !== null) {
      splitInput.fulfillerAccountRef = command.fulfillerAccountRef;
    }
    const plan = buildSplitPlan(splitInput);
    assertSplitPlanBalanced(plan, command.amountFen);
    return plan;
  }

  private isTerminalPayment(payment: PaymentTransactionRecord): boolean {
    return payment.status === 'succeeded' || payment.status === 'refund_pending' || payment.status === 'refunded';
  }

  private hasClientParams(payment: PaymentTransactionRecord): boolean {
    const params = stored(payment).clientParams;
    return Boolean(params && Object.keys(params).length > 0);
  }

  /** 轮询等待在途请求补齐 clientParams，避免并发请求重复调用上游 createTrade。 */
  private async waitForIntentParams(id: string, timeoutMs: number): Promise<PaymentTransactionRecord | null> {
    const deadline = Date.now() + timeoutMs;
    let record = await this.deps.transactions.findById(id);
    while (Date.now() < deadline) {
      if (record && (this.hasClientParams(record) || this.isTerminalPayment(record))) return record;
      await new Promise((resolve) => setTimeout(resolve, 50));
      record = await this.deps.transactions.findById(id);
    }
    return record;
  }

  /**
   * 调用上游 createTrade 并条件更新占位记录。
   * 上游失败 → 标记 failed（可重试）；同一 paymentNo 幂等重放，不产生重复上游交易（P1-2）。
   */
  private async completeIntentWithProvider(
    record: PaymentTransactionRecord,
    command: CreatePaymentIntentCommand,
    plan: SplitPlan | null,
  ): Promise<PaymentIntentResult> {
    const resolvedPlan = plan ?? this.buildPlan(command);
    const now = this.deps.clock.now();
    const expiresAt = new Date(now.getTime() + this.ttlMinutes() * 60000);
    let trade: { providerTradeNo: string | null; clientParams: Record<string, string>; expiresAt: string };
    try {
      trade = await this.deps.provider.createTrade({
        outTradeNo: record.paymentNo,
        subject: command.subject,
        amountFen: record.amountFen,
        returnPath: command.returnPath,
        ...(command.tradeType ? { tradeType: command.tradeType } : {}),
        notifyUrl: this.deps.notifyUrl ?? null,
        expiresAt,
        splitPlan: resolvedPlan,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.deps.transactions.updateStatusConditional({
        id: record.id,
        fromStatuses: ['created', 'pending'],
        status: 'failed',
        providerPayload: mergePayload(stored(record), { lastProviderError: { reason, at: now.toISOString() } }),
        at: now,
      });
      throw new KttError('KTT_2501', '支付上游创建失败，可重试', { reason });
    }
    const payload = mergePayload(stored(record), {
      plan: resolvedPlan,
      providerTradeNo: trade.providerTradeNo,
      clientParams: trade.clientParams,
      tradeExpiresAt: trade.expiresAt,
      notifyIds: stored(record).notifyIds ?? [],
      refunds: stored(record).refunds ?? [],
    });
    const completed = await this.deps.transactions.completeIntent({
      id: record.id,
      fromStatuses: ['created', 'pending', 'failed'],
      providerTradeNo: trade.providerTradeNo,
      providerPayload: payload,
      at: now,
    });
    const finalRecord = completed ?? record;
    return {
      paymentId: finalRecord.id,
      paymentNo: finalRecord.paymentNo,
      status: 'created',
      alipayTradeParams: trade.clientParams,
      expiresAt: trade.expiresAt,
    };
  }

  /** GET /hotel-orders/:id 与 GET /shopping-orders/:id：读支付单与分账（只读，不做结算）。 */
  async getPaymentForBusinessOrder(input: {
    purpose: PaymentPurpose;
    businessOrderId: string;
  }): Promise<{ payment: PaymentTransactionRecord | null; splits: PaymentSplitRecord[] }> {
    const rows = await this.deps.transactions.listByBusinessOrder(input.purpose, input.businessOrderId);
    const payment = rows.find((row) => row.status === 'succeeded' || row.status === 'refund_pending' || row.status === 'refunded') ?? rows[0] ?? null;
    if (!payment) return { payment: null, splits: [] };
    const splits = await this.deps.splits.listByPaymentId(payment.id);
    return { payment, splits };
  }

  private isIntentActive(payment: PaymentTransactionRecord): boolean {
    const expiresAt = stored(payment).tradeExpiresAt;
    const ttl = this.ttlMinutes() * 60000;
    const deadline = expiresAt ? new Date(expiresAt).getTime() : payment.createdAt.getTime() + ttl;
    return deadline > this.deps.clock.now().getTime();
  }

  private expiresAtFrom(payment: PaymentTransactionRecord): string {
    return new Date(payment.createdAt.getTime() + this.ttlMinutes() * 60000).toISOString();
  }

  private reuseIntent(payment: PaymentTransactionRecord): PaymentIntentResult {
    const payload = stored(payment);
    return {
      paymentId: payment.id,
      paymentNo: payment.paymentNo,
      status: 'reused',
      alipayTradeParams: payload.clientParams ?? {},
      expiresAt: payload.tradeExpiresAt ?? this.expiresAtFrom(payment),
    };
  }

  /**
   * POST /webhooks/alipay/payment 与 /webhooks/alipay/refund：
   * 验签 -> 金额/商户校验 -> 去重 -> 状态迁移 -> 分账任务。
   */
  async handleNotification(input: {
    rawBody: Buffer;
    headers: Record<string, string>;
  }): Promise<NotificationResult> {
    const rawText = input.rawBody.toString('utf8').slice(0, RAW_NOTIFICATION_MAX);
    let verified: VerifiedPaymentNotification;
    try {
      verified = this.deps.provider.verifyNotification(input.rawBody, input.headers);
    } catch (error) {
      // P1-12：被拒绝的通知同样留痕（原始报文 + 原因），便于对账与争议处理。
      await this.auditRejectedNotification(input.rawBody, error);
      throw this.mapVerifyError(error);
    }
    if (verified.notifyType === 'refund') return this.handleRefundNotification(verified, rawText);
    return this.handlePaymentNotification(verified, rawText);
  }

  /** 将适配器错误映射为对外契约错误码（§7.6 仅 KTT_2502 / KTT_2503）。 */
  private mapVerifyError(error: unknown): KttError {
    const code = (error as { code?: string }).code;
    if (code === 'ALIPAY_MERCHANT_MISMATCH') {
      return new KttError('KTT_2503', '支付金额或商户不匹配', { reason: 'merchant_mismatch' });
    }
    if (code === 'ALIPAY_CURRENCY_MISMATCH') {
      return new KttError('KTT_2503', '支付金额或商户不匹配', { reason: 'currency_mismatch' });
    }
    if (code === 'ALIPAY_NOTIFICATION_INVALID') {
      return new KttError('KTT_2502', '支付回调验签失败', { reason: 'invalid_notification' });
    }
    return new KttError('KTT_2502', '支付回调验签失败', { reason: 'signature_invalid' });
  }

  private async auditRejectedNotification(rawBody: Buffer, error: unknown): Promise<void> {
    try {
      const code = (error as { code?: string }).code ?? 'ALIPAY_SIGNATURE_INVALID';
      const message = error instanceof Error ? error.message : String(error);
      await this.deps.audit.append({
        actorType: 'system',
        actorId: null,
        action: 'payment.notification.rejected',
        resourceType: 'payment_transaction',
        resourceId: null,
        requestId: null,
        ipHash: null,
        beforeData: null,
        afterData: { code, message, raw: rawBody.toString('utf8').slice(0, RAW_NOTIFICATION_MAX) },
      });
    } catch {
      // 审计写入失败不得掩盖原始的拒绝语义（通知仍会被拒绝）。
    }
  }

  private async handlePaymentNotification(verified: VerifiedPaymentNotification, rawText: string): Promise<NotificationResult> {
    const payment = await this.deps.transactions.findByPaymentNo(verified.outTradeNo);
    if (!payment) {
      throw new KttError('KTT_2503', '支付金额或商户不匹配', { outTradeNo: verified.outTradeNo, reason: 'unknown_trade' });
    }
    if (verified.totalAmountFen !== payment.amountFen) {
      throw new KttError('KTT_2503', '支付金额或商户不匹配', {
        expectedFen: payment.amountFen,
        actualFen: verified.totalAmountFen,
      });
    }

    const payload = stored(payment);
    const notifyId = verified.notifyId;

    if (isSuccessfulTradeStatus(verified.tradeStatus)) {
      if ((payload.notifyIds ?? []).includes(notifyId) && this.isTerminalPayment(payment)) {
        // 重复通知的修复路径：补齐缺失的订单结算 / outbox 待投递事件，驱动收敛而非仅返回 duplicate。
        await this.repairPaidPayment(payment.id, rawText);
        return { outcome: 'duplicate', paymentNo: payment.paymentNo, paymentStatus: payment.status };
      }

      const now = this.deps.clock.now();
      // P1-1：支付状态 + 业务订单 + 库存 + 待投递 outbox + 审计 同一事务；任一失败整体回滚，重放可收敛。
      const outcome = await this.deps.uow.run(async (scope) => {
        const updated = await scope.transactions.updateStatusConditional({
          id: payment.id,
          fromStatuses: ['created', 'pending'],
          status: 'succeeded',
          providerTradeNo: verified.providerTradeNo,
          providerPayload: mergePayload(payload, {
            notifyIds: [...(payload.notifyIds ?? []), notifyId],
            latestNotification: verified.rawParams,
            latestNotificationRaw: rawText,
            providerTradeNo: verified.providerTradeNo,
          }),
          paidAt: now,
          at: now,
        });
        if (!updated) return { kind: 'conflict' as const };
        await scope.settlement.markPaid({
          purpose: updated.purpose,
          businessOrderId: updated.businessOrderId,
          paymentId: updated.id,
          paymentNo: updated.paymentNo,
        });
        const plan = requirePlan(updated);
        if (plan && plan.entries.length > 0) {
          await scope.outbox.append({
            aggregateType: PAYMENT_OUTBOX_AGGREGATE,
            aggregateId: updated.id,
            eventType: PAYMENT_SPLIT_DISPATCH_EVENT,
            payload: { paymentId: updated.id },
          });
        }
        await scope.audit.append({
          actorType: 'system',
          actorId: null,
          action: 'payment.succeeded',
          resourceType: 'payment_transaction',
          resourceId: updated.id,
          requestId: null,
          ipHash: null,
          beforeData: { status: payment.status },
          afterData: { status: 'succeeded', providerTradeNo: updated.providerTradeNo },
        });
        return { kind: 'processed' as const, updated };
      });

      if (outcome.kind === 'conflict') {
        const current = await this.deps.transactions.findById(payment.id);
        if (current && this.isTerminalPayment(current)) {
          await this.repairPaidPayment(payment.id, rawText);
          return { outcome: 'duplicate', paymentNo: payment.paymentNo, paymentStatus: current.status };
        }
        throw new KttError('KTT_2503', '支付金额或商户不匹配', { reason: 'state_conflict' });
      }
      return { outcome: 'processed', paymentNo: outcome.updated.paymentNo, paymentStatus: outcome.updated.status };
    }

    if (isClosedTradeStatus(verified.tradeStatus)) {
      const now = this.deps.clock.now();
      const updated = await this.deps.transactions.updateStatusConditional({
        id: payment.id,
        fromStatuses: ['created', 'pending'],
        status: 'closed',
        providerPayload: mergePayload(payload, {
          notifyIds: [...(payload.notifyIds ?? []), notifyId],
          latestNotification: verified.rawParams,
          latestNotificationRaw: rawText,
        }),
        at: now,
      });
      return {
        outcome: updated ? 'processed' : 'duplicate',
        paymentNo: payment.paymentNo,
        paymentStatus: updated ? 'closed' : payment.status,
      };
    }

    return { outcome: 'ignored', paymentNo: payment.paymentNo, paymentStatus: payment.status };
  }

  /**
   * 重复回调的修复路径（P1-1）：支付已成功但订单/库存未结算或 outbox 待投递事件缺失时补齐（幂等），
   * 使重复通知也能驱动系统收敛，而不是单纯返回 duplicate。
   */
  private async repairPaidPayment(paymentId: string, rawText: string): Promise<void> {
    try {
      await this.deps.uow.run(async (scope) => {
        const current = await scope.transactions.findById(paymentId);
        if (!current || !this.isTerminalPayment(current)) return;
        await scope.settlement.markPaid({
          purpose: current.purpose,
          businessOrderId: current.businessOrderId,
          paymentId: current.id,
          paymentNo: current.paymentNo,
        });
        const plan = requirePlan(current);
        if (plan && plan.entries.length > 0) {
          const existing = await scope.outbox.findLatest(PAYMENT_OUTBOX_AGGREGATE, current.id, PAYMENT_SPLIT_DISPATCH_EVENT);
          if (!existing) {
            await scope.outbox.append({
              aggregateType: PAYMENT_OUTBOX_AGGREGATE,
              aggregateId: current.id,
              eventType: PAYMENT_SPLIT_DISPATCH_EVENT,
              payload: { paymentId: current.id, repaired: true, raw: rawText.slice(0, 200) },
            });
          }
        }
      });
    } catch {
      // 修复失败不影响本次“重复”语义；outbox 投递器与巡检继续兜底。
    }
  }

  /**
   * outbox 投递器（跨系统下游副作用）：幂等消费未发布事件。
   * payment.split.dispatch → 入队分账任务（dedupeKey = paymentId，天然去重）；
   * 支付尚未成功时保持未发布以便重试；重复投递不产生副作用（executeSplit 幂等）。
   */
  async dispatchOutbox(input: { limit?: number } = {}): Promise<{ scanned: number; dispatched: number; skipped: number }> {
    const events = await this.deps.outbox.listUnpublished(input.limit ?? 20);
    let dispatched = 0;
    let skipped = 0;
    for (const event of events) {
      if (event.eventType !== PAYMENT_SPLIT_DISPATCH_EVENT) {
        // 未知事件类型：不阻塞队列，标记已发布（当前支付域无其它 outbox 事件类型）。
        await this.deps.outbox.markPublished(event.id, this.deps.clock.now());
        skipped += 1;
        continue;
      }
      const paymentId = (event.payload as { paymentId?: unknown }).paymentId;
      if (typeof paymentId !== 'string' || paymentId.length === 0) {
        await this.deps.outbox.markPublished(event.id, this.deps.clock.now());
        skipped += 1;
        continue;
      }
      const payment = await this.deps.transactions.findById(paymentId);
      if (!payment) {
        await this.deps.outbox.markPublished(event.id, this.deps.clock.now());
        skipped += 1;
        continue;
      }
      if (payment.status === 'created' || payment.status === 'pending') {
        // 支付尚未成功：保持未发布，待后续 tick 重试。
        await this.deps.outbox.incrementAttempt(event.id);
        continue;
      }
      const plan = requirePlan(payment);
      if (plan && plan.entries.length > 0) {
        await this.deps.jobs.enqueue({
          jobType: PAYMENT_SPLIT_JOB_TYPE,
          payload: { paymentId: payment.id },
          dedupeKey: payment.id,
          maxAttempts: 5,
          priority: 30,
        });
      }
      await this.deps.outbox.markPublished(event.id, this.deps.clock.now());
      dispatched += 1;
    }
    return { scanned: events.length, dispatched, skipped };
  }

  private async handleRefundNotification(verified: VerifiedPaymentNotification, rawText: string): Promise<NotificationResult> {
    const payment = await this.deps.transactions.findByPaymentNo(verified.outTradeNo);
    if (!payment) {
      throw new KttError('KTT_2503', '支付金额或商户不匹配', { outTradeNo: verified.outTradeNo, reason: 'unknown_trade' });
    }
    if (verified.refundAmountFen !== null && verified.refundAmountFen !== undefined && verified.refundAmountFen > payment.amountFen) {
      throw new KttError('KTT_2503', '支付金额或商户不匹配', { refundFen: verified.refundAmountFen });
    }

    const payload = stored(payment);
    // 同一回调通知重复投递：即使 outRefundNo 变化，也按 notifyId 兜底判重。
    if ((payload.notifyIds ?? []).includes(verified.notifyId)) {
      return { outcome: 'duplicate', paymentNo: payment.paymentNo, paymentStatus: payment.status };
    }
    const refundKey = verified.outRefundNo ?? verified.notifyId;
    if ((payload.refunds ?? []).some((row) => row.outRequestNo === refundKey)) {
      return { outcome: 'duplicate', paymentNo: payment.paymentNo, paymentStatus: payment.status };
    }

    if (!isSuccessfulRefundStatus(verified.refundStatus)) {
      return { outcome: 'ignored', paymentNo: payment.paymentNo, paymentStatus: payment.status };
    }

    const now = this.deps.clock.now();
    // P1-1：退款状态 + 分账逆向 + 业务订单 + 审计 同一事务；任一失败整体回滚，重放可收敛。
    const outcome = await this.deps.uow.run(async (scope) => {
      let record = payment;
      if (record.status === 'succeeded') {
        const moved = await scope.transactions.updateStatusConditional({
          id: record.id,
          fromStatuses: ['succeeded'],
          status: 'refund_pending',
          at: now,
        });
        if (moved) record = moved;
      }
      const refunded = await scope.transactions.updateStatusConditional({
        id: record.id,
        fromStatuses: ['refund_pending'],
        status: 'refunded',
        providerPayload: mergePayload(stored(record), {
          notifyIds: [...(stored(record).notifyIds ?? []), verified.notifyId],
          latestNotificationRaw: rawText,
          refunds: [
            ...(stored(record).refunds ?? []),
            {
              outRequestNo: refundKey,
              providerRefundNo: null,
              refundAmountFen: verified.refundAmountFen ?? payment.amountFen,
              status: verified.refundStatus ?? 'SUCCESS',
              at: now.toISOString(),
            },
          ],
        }),
        at: now,
      });
      if (!refunded) return { kind: 'conflict' as const };
      await this.reverseSplits(scope.splits, payment.id, now);
      await scope.settlement.markRefunded({
        purpose: refunded.purpose,
        businessOrderId: refunded.businessOrderId,
        paymentId: refunded.id,
        paymentNo: refunded.paymentNo,
      });
      await scope.audit.append({
        actorType: 'system',
        actorId: null,
        action: 'payment.refund_notified',
        resourceType: 'payment_transaction',
        resourceId: refunded.id,
        requestId: null,
        ipHash: null,
        beforeData: { status: payment.status },
        afterData: { status: 'refunded', refundKey },
      });
      return { kind: 'refunded' as const, refunded };
    });

    if (outcome.kind === 'conflict') {
      const current = await this.deps.transactions.findById(payment.id);
      if (current && current.status === 'refunded') {
        return { outcome: 'duplicate', paymentNo: payment.paymentNo, paymentStatus: current.status };
      }
      throw new KttError('KTT_2003', '当前支付单状态不允许该操作', { status: current?.status ?? 'unknown' });
    }
    return { outcome: 'refunded', paymentNo: outcome.refunded.paymentNo, paymentStatus: outcome.refunded.status };
  }

  /** 主动退款（商家拒绝/取消触发；重复调用返回同一结果）。 */
  async refund(command: RefundCommand): Promise<RefundOutcome> {
    const payment = await this.deps.transactions.findByPaymentNo(command.paymentNo);
    if (!payment) throw new KttError('KTT_1003', '支付单不存在');
    const refundAmountFen = command.refundAmountFen ?? payment.amountFen;
    if (!Number.isInteger(refundAmountFen) || refundAmountFen <= 0 || refundAmountFen > payment.amountFen) {
      throw new KttError('KTT_1000', '退款金额非法', { refundAmountFen, amountFen: payment.amountFen });
    }
    if (payment.status === 'refunded') {
      const existing = (stored(payment).refunds ?? [])[0];
      return {
        paymentNo: payment.paymentNo,
        status: 'already_refunded',
        refundAmountFen: existing?.refundAmountFen ?? refundAmountFen,
        outRequestNo: existing?.outRequestNo ?? command.outRequestNo ?? refundRequestNo(payment.paymentNo),
        providerRefundNo: existing?.providerRefundNo ?? null,
      };
    }
    if (payment.status !== 'succeeded' && payment.status !== 'refund_pending') {
      throw new KttError('KTT_2003', '当前支付单状态不允许退款', { status: payment.status });
    }

    const now = this.deps.clock.now();
    let record = payment;
    if (record.status === 'succeeded') {
      assertPaymentTransition(record.status, 'refund_pending');
      const moved = await this.deps.transactions.updateStatusConditional({
        id: record.id,
        fromStatuses: ['succeeded'],
        status: 'refund_pending',
        at: now,
      });
      if (!moved) throw new KttError('KTT_2003', '当前支付单状态不允许退款', { status: record.status });
      record = moved;
    }

    const outRequestNo = command.outRequestNo ?? refundRequestNo(record.paymentNo, (stored(record).refunds ?? []).length + 1);
    let result;
    try {
      result = await this.deps.provider.refund({
        outTradeNo: record.paymentNo,
        providerTradeNo: record.providerTradeNo,
        outRequestNo,
        refundAmountFen,
        totalAmountFen: record.amountFen,
        reason: command.reason ?? null,
      });
    } catch (error) {
      await this.deps.transactions.updateStatusConditional({
        id: record.id,
        fromStatuses: ['refund_pending'],
        status: 'succeeded',
        at: this.deps.clock.now(),
      });
      throw new KttError('KTT_2501', '退款调用失败，支付单已回退为成功', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }

    const at = this.deps.clock.now();
    if (result.status === 'succeeded') {
      const refundRecord: RefundRecord = {
        outRequestNo,
        providerRefundNo: result.providerRefundNo ?? null,
        refundAmountFen,
        status: 'REFUND_SUCCESS',
        at: at.toISOString(),
      };
      // P2-7：渠道退款成功后，支付单状态 + 分账逆向 + 业务订单结算 + 审计必须同一事务，
      // 否则会出现「渠道已退、本地仍显示退款中 / 分账未逆向」的永久不一致。
      const refunded = await this.deps.uow.run(async (scope) => {
        const next = await scope.transactions.updateStatusConditional({
          id: record.id,
          fromStatuses: ['refund_pending'],
          status: 'refunded',
          providerPayload: mergePayload(stored(record), {
            refunds: [...(stored(record).refunds ?? []), refundRecord],
          }),
          at,
        });
        if (!next) throw new KttError('KTT_2003', '当前支付单状态不允许该操作', { status: record.status });
        const reversedSplitCount = await this.reverseSplits(scope.splits, record.id, at);
        await scope.settlement.markRefunded({
          purpose: next.purpose,
          businessOrderId: next.businessOrderId,
          paymentId: next.id,
          paymentNo: next.paymentNo,
        });
        await scope.audit.append({
          actorType: command.actorId ? 'staff' : 'system',
          actorId: command.actorId ?? null,
          action: 'payment.refund',
          resourceType: 'payment_transaction',
          resourceId: next.id,
          requestId: command.requestId ?? null,
          ipHash: command.ipHash ?? null,
          beforeData: { status: record.status },
          afterData: { status: 'refunded', outRequestNo, refundAmountFen, reversedSplitCount },
        });
        return next;
      });
      return {
        paymentNo: refunded.paymentNo,
        status: 'succeeded',
        refundAmountFen,
        outRequestNo,
        providerRefundNo: result.providerRefundNo ?? null,
      };
    }

    await this.deps.transactions.updateStatusConditional({
      id: record.id,
      fromStatuses: ['refund_pending'],
      status: 'succeeded',
      providerPayload: mergePayload(stored(record), {
        lastRefundFailure: { outRequestNo, reason: result.failureReason ?? 'refund_failed', at: at.toISOString() },
      }),
      at,
    });
    return {
      paymentNo: record.paymentNo,
      status: 'failed',
      refundAmountFen,
      outRequestNo,
      providerRefundNo: result.providerRefundNo ?? null,
      failureReason: result.failureReason ?? 'refund_failed',
    };
  }

  /**
   * 逆向分账（P0-10）：已成功的必须冲回；尚未执行（pending / processing）的也一并置为
   * reversed，避免退款后分账作业继续打款。失败行保留原状态，交对账处理。
   */
  private async reverseSplits(splits: PaymentSplitRepositoryPort, paymentId: string, at: Date): Promise<number> {
    const rows = await splits.listByPaymentId(paymentId);
    let reversed = 0;
    for (const row of rows) {
      if (row.status !== 'succeeded' && row.status !== 'pending' && row.status !== 'processing') continue;
      const updated = await splits.updateStatusConditional({
        id: row.id,
        fromStatuses: [row.status],
        status: 'reversed',
        at,
      });
      if (updated) reversed += 1;
    }
    return reversed;
  }

  /** 分账任务（job_queue handler）：幂等；重复执行不重复建账。 */
  async executeSplit(input: { paymentId: string }): Promise<SplitExecutionSummary> {
    const payment = await this.deps.transactions.findById(input.paymentId);
    if (!payment) throw new KttError('KTT_1003', '支付单不存在');
    if (payment.status === 'created' || payment.status === 'pending') {
      throw new KttError('KTT_2003', '支付未成功，不可分账', { status: payment.status });
    }
    const plan = requirePlan(payment);
    if (!plan || plan.entries.length === 0) {
      return { paymentId: payment.id, created: 0, succeeded: 0, failed: 0, skipped: 0 };
    }
    assertSplitPlanBalanced(plan, payment.amountFen);

    // P0-2：先幂等补齐分账行（唯一索引兜底），再取全量。
    // 旧实现只在「一行都没有」时插入，部分创建或并发场景会重复插入。
    let rows = await this.deps.splits.listByPaymentId(payment.id);
    let created = 0;
    if (rows.length < plan.entries.length) {
      const inserted = await this.deps.splits.createMany(
        plan.entries.map((entry) => ({
          paymentTransactionId: payment.id,
          recipientType: entry.recipientType,
          recipientAccountRef: entry.recipientAccountRef,
          amountFen: entry.amountFen,
          status: 'pending' as const,
        })),
      );
      created = inserted.length;
      rows = await this.deps.splits.listByPaymentId(payment.id);
    }

    let succeeded = 0;
    let failed = 0;
    let skipped = 0;
    for (const row of rows) {
      if (row.status === 'succeeded' || row.status === 'reversed') {
        skipped += 1;
        continue;
      }
      const at = this.deps.clock.now();
      if (row.status === 'pending' || row.status === 'failed') {
        // P0-2：原子抢占。抢占失败说明另一个 worker 已接手（或状态已变），
        // 必须跳过，绝不继续调用渠道——否则就是重复分账。
        const claimed = await this.deps.splits.updateStatusConditional({
          id: row.id,
          fromStatuses: [row.status],
          status: 'processing',
          at,
        });
        if (!claimed) {
          skipped += 1;
          continue;
        }
      } else if (row.status === 'processing') {
        // 另一个 worker 正在处理：未超过僵死窗口一律跳过（并发双跑的最大风险点）。
        // 超过窗口才视为崩溃遗留，可接管；接管依赖渠道侧稳定 outSplitNo 的幂等语义。
        const staleBefore = at.getTime() - 5 * 60 * 1000;
        if (row.updatedAt.getTime() > staleBefore) {
          skipped += 1;
          continue;
        }
      } else {
        skipped += 1;
        continue;
      }
      try {
        const result = await this.deps.provider.createSplit({
          outTradeNo: payment.paymentNo,
          providerTradeNo: payment.providerTradeNo,
          outSplitNo: 'SPLIT-' + payment.paymentNo + '-' + row.id.slice(0, 8),
          amountFen: row.amountFen,
          recipientAccountRef: row.recipientAccountRef,
          recipientType: row.recipientType,
        });
        if (result.status === 'succeeded') {
          await this.deps.splits.updateStatusConditional({
            id: row.id,
            fromStatuses: ['processing'],
            status: 'succeeded',
            providerSplitNo: result.providerSplitNo ?? null,
            at: this.deps.clock.now(),
          });
          succeeded += 1;
        } else {
          await this.deps.splits.updateStatusConditional({
            id: row.id,
            fromStatuses: ['processing'],
            status: 'failed',
            failureReason: result.failureReason ?? 'split_failed',
            at: this.deps.clock.now(),
          });
          failed += 1;
        }
      } catch (error) {
        await this.deps.splits.updateStatusConditional({
          id: row.id,
          fromStatuses: ['processing'],
          status: 'failed',
          failureReason: error instanceof Error ? error.message : String(error),
          at: this.deps.clock.now(),
        });
        failed += 1;
      }
    }
    await this.deps.audit.append({
      actorType: 'system',
      actorId: null,
      action: 'payment.split.execute',
      resourceType: 'payment_transaction',
      resourceId: payment.id,
      requestId: null,
      ipHash: null,
      beforeData: null,
      afterData: { created, succeeded, failed, skipped },
    });
    return { paymentId: payment.id, created, succeeded, failed, skipped };
  }
}
