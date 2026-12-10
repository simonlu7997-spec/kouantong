/**
 * @ktt/domain-shopping / application / shopping-order-service —— 报价选择、订单履约状态机与交付确认
 * （ARCH_SPEC Task 16 / §7.3 / §7.4 / §7.7 / §10.5）。
 *
 * 关键不变量：
 * - 一个 request 仅一个 order：唯一键 + 冲突回读（幂等事实来源）。
 * - 履约状态迁移逐条对照 §7.7；非法迁移显式 KTT_2003；乐观锁冲突 KTT_1005。
 * - 支付成功由 PaymentService 经 BusinessOrderSettlementPort 调用 markPaid（§6.3 规则 5）。
 */
import { KttError } from '@ktt/contracts';
import { assertOrderTransition } from '../domain/order-status.ts';
import { splitServiceFee, SHOPPING_SERVICE_FEE_RATE } from '../domain/fees.ts';
import { generatePickupCode } from '../domain/pickup-code.ts';
import { generateShoppingOrderNo } from '../domain/ids.ts';
import type {
  AuditRepositoryPort,
  ClockPort,
  DispatchTaskRecord,
  DispatchTaskRepositoryPort,
  IdGeneratorPort,
  MerchantDirectoryPort,
  ShoppingOrderRecord,
  ShoppingOrderRepositoryPort,
  ShoppingOrderStatus,
  ShoppingQuoteRecord,
  ShoppingQuoteRepositoryPort,
  ShoppingRequestRepositoryPort,
} from '../ports/index.ts';

/**
 * 代搜下单事务边界（P2-1）：选中报价后必须原子完成
 * 「建订单 + 标记报价 + 建派单 + 更新需求状态 + 审计」，
 * 否则任一步失败会留下没有派单的半成品订单，且重试会因唯一约束持续报“数据不完整”。
 */
export interface ShoppingOrderUnitOfWorkPort {
  run<T>(
    fn: (scope: {
      orders: ShoppingOrderRepositoryPort;
      quotes: ShoppingQuoteRepositoryPort;
      dispatch: DispatchTaskRepositoryPort;
      requests: ShoppingRequestRepositoryPort;
      audit: AuditRepositoryPort | null;
    }) => Promise<T>,
  ): Promise<T>;
}

export interface ShoppingOrderServiceDeps {
  requests: ShoppingRequestRepositoryPort;
  quotes: ShoppingQuoteRepositoryPort;
  orders: ShoppingOrderRepositoryPort;
  dispatch: DispatchTaskRepositoryPort;
  merchants: MerchantDirectoryPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  audit?: AuditRepositoryPort;
  /** 平台在服务费中的协调费占比（默认 40%）。 */
  platformShare?: number;
  /** 派单时限（分钟，默认 30）。 */
  dispatchDueMinutes?: number;
  /** 事务边界；缺省就地执行（保持既有单元测试兼容）。 */
  uow?: ShoppingOrderUnitOfWorkPort;
}

/** 平台分成：服务费的 50%（即商品价的 5%）。 */
export const DEFAULT_PLATFORM_SHARE = 0.5;
export const DEFAULT_DISPATCH_DUE_MINUTES = 30;

export interface SelectQuoteCommand {
  visitorId: string;
  requestId: string;
  quoteId: string;
  preferredFulfillerMerchantId?: string | null;
  /** 购买数量（1–99，缺省 1）。 */
  quantity?: number;
}

export interface SelectQuoteResult {
  order: ShoppingOrderRecord;
  quote: ShoppingQuoteRecord;
  dispatchTask: DispatchTaskRecord;
  created: boolean;
}

export class ShoppingOrderService {
  readonly deps: ShoppingOrderServiceDeps;

  constructor(deps: ShoppingOrderServiceDeps) {
    this.deps = deps;
  }

  private platformShare(): number {
    return this.deps.platformShare ?? DEFAULT_PLATFORM_SHARE;
  }

  /** 核销提货码：仅订单归属商家可操作，且只能核销一次。 */
  async redeemPickupCode(input: {
    merchantId: string;
    orderId: string;
    staffUserId: string;
  }): Promise<ShoppingOrderRecord> {
    const order = await this.deps.orders.findById(input.orderId);
    if (!order) throw new KttError('KTT_1003', '订单不存在');
    if (order.fulfillerMerchantId !== input.merchantId) {
      throw new KttError('KTT_1002', '订单不属于当前商家');
    }
    if (order.pickupRedeemedAt !== null) throw new KttError('KTT_2003', '提货码已核销');
    const updated = await this.deps.orders.redeemPickupCode(order.id, input.staffUserId, this.deps.clock.now());
    if (!updated) throw new KttError('KTT_2003', '提货码已核销');
    return updated;
  }

  /** 代购商标记「已按联盟链接下单」：仅订单归属商家可操作。 */
  async setSourceLinkUsed(input: {
    merchantId: string;
    orderId: string;
    used: boolean;
  }): Promise<ShoppingOrderRecord> {
    const order = await this.deps.orders.findById(input.orderId);
    if (!order) throw new KttError('KTT_1003', '订单不存在');
    if (order.fulfillerMerchantId !== input.merchantId) {
      throw new KttError('KTT_1002', '订单不属于当前商家');
    }
    const updated = await this.deps.orders.setSourceLinkUsed(order.id, input.used);
    if (!updated) throw new KttError('KTT_1003', '订单不存在');
    return updated;
  }

  /** POST /shopping/requests/:id/select。 */
  async selectQuote(command: SelectQuoteCommand): Promise<SelectQuoteResult> {
    const request = await this.deps.requests.findById(command.requestId);
    if (!request) throw new KttError('KTT_1003', '代搜需求不存在');
    if (request.visitorId !== command.visitorId) throw new KttError('KTT_1002', '资源不属于当前访客');
    if (request.status === 'cancelled') throw new KttError('KTT_2003', '需求已取消', { status: request.status });

    const existing = await this.deps.orders.findByRequestId(request.id);
    if (existing) return this.existing(existing);

    const quote = await this.deps.quotes.findById(command.quoteId);
    if (!quote || quote.shoppingRequestId !== request.id) throw new KttError('KTT_1003', '报价不存在');
    const now = this.deps.clock.now();
    if (quote.expiresAt.getTime() <= now.getTime()) throw new KttError('KTT_2101', '报价已过期');

    const fulfiller = await this.resolveFulfiller(command.preferredFulfillerMerchantId ?? null);
    // 数量：1–99，缺省 1；商品价与服务费按数量放大，运费按单次计。
    const quantity = Math.min(Math.max(Math.round(command.quantity ?? 1), 1), 99);
    const goodsAmountFen = quote.itemPriceFen * quantity;
    // 统一按当前规则计算服务费（商品价 10%），避免旧报价沿用历史费率。
    const serviceFeeFen = Math.round(goodsAmountFen * SHOPPING_SERVICE_FEE_RATE);
    const fees = splitServiceFee({
      goodsAmountFen,
      shippingAmountFen: quote.estimatedShippingFen,
      serviceFeeFen,
      platformShare: this.platformShare(),
    });
    const paymentMode = fulfiller && fulfiller.alipayAccountRef ? 'alipay_split' : 'merchant_direct';

    // P2-1：以下五步必须同一事务（建单/标记报价/建派单/更新需求/审计）。
    return this.unitOfWork().run(async (scope) => {
    let order: ShoppingOrderRecord;
    try {
      order = await scope.orders.create({
        orderNo: generateShoppingOrderNo(now, this.deps.ids.next()),
        shoppingRequestId: request.id,
        shoppingQuoteId: quote.id,
        visitorId: request.visitorId,
        fulfillerMerchantId: fulfiller ? fulfiller.id : null,
        goodsAmountFen,
        shippingAmountFen: quote.estimatedShippingFen,
        serviceFeeFen: fees.serviceFeeFen,
        platformFeeFen: fees.platformFeeFen,
        fulfillerFeeFen: fees.fulfillerFeeFen,
        totalPayableFen: fees.totalPayableFen,
        paymentMode,
        // 代购商按此联盟链接下单才可能返点：下单时固化到订单，后续服务商端展示。
        sourceUrl:
          typeof quote.sourceSnapshot.sourceUrl === 'string' && quote.sourceSnapshot.sourceUrl.length > 0
            ? quote.sourceSnapshot.sourceUrl
            : null,
        // 提货码：服务端生成、写入订单，客户端与服务商端都展示，核销后失效。
        pickupCode: generatePickupCode(),
        status: 'pending_payment',
      });
    } catch (error) {
      // 并发 select：命中 shopping_request_id 唯一键后回读既有订单，保证「一个 request 仅一个 order」。
      const raced = await scope.orders.findByRequestId(request.id);
      if (raced) return this.existing(raced);
      throw error;
    }

    await scope.quotes.markSelected(quote.id, now);
    const dispatchTask = await scope.dispatch.create({
      shoppingOrderId: order.id,
      assignedMerchantId: order.fulfillerMerchantId,
      assignedStaffUserId: null,
      status: order.fulfillerMerchantId ? 'assigned' : 'pending',
      dueAt: new Date(now.getTime() + (this.deps.dispatchDueMinutes ?? DEFAULT_DISPATCH_DUE_MINUTES) * 60000),
    });
    await scope.requests.updateStatus({
      id: request.id,
      fromStatuses: ['quoted', 'searching', 'selected'],
      status: order.fulfillerMerchantId ? 'dispatched' : 'selected',
      at: now,
    });
    await scope.audit?.append({
      actorType: 'visitor',
      actorId: request.visitorId,
      action: 'shopping.quote.select',
      resourceType: 'shopping_order',
      resourceId: order.id,
      requestId: null,
      ipHash: null,
      beforeData: { requestId: request.id, quoteId: quote.id },
      afterData: { orderNo: order.orderNo, status: order.status, paymentMode },
    });
    return { order, quote, dispatchTask, created: true };
    });
  }

  /** 事务边界；缺省就地执行。 */
  private unitOfWork(): ShoppingOrderUnitOfWorkPort {
    return (
      this.deps.uow ?? {
        run: (fn) =>
          fn({
            orders: this.deps.orders,
            quotes: this.deps.quotes,
            dispatch: this.deps.dispatch,
            requests: this.deps.requests,
            audit: this.deps.audit ?? null,
          }),
      }
    );
  }

  private async existing(order: ShoppingOrderRecord): Promise<SelectQuoteResult> {
    const [quote, dispatchTask] = await Promise.all([
      this.deps.quotes.findById(order.shoppingQuoteId),
      this.deps.dispatch.findByOrderId(order.id),
    ]);
    if (!quote || !dispatchTask) throw new KttError('KTT_9000', '代搜订单数据不完整');
    return { order, quote, dispatchTask, created: false };
  }

  /**
   * 解析履约商家。
   *
   * 只认调用方显式指定的商家；没有就返回 null，由运营在后台「派给商家」时绑定。
   * 原实现对空值兜底成 listActiveFulfillers(1)（取第一个活跃履约商），
   * 导致订单一创建就 assigned、派单任务跳过 pending、支付模式也被随机商家决定，
   * 与 ARCH_SPEC §46「运营派给合作宾馆/商家」的流程冲突。
   */
  private async resolveFulfiller(preferred: string | null) {
    if (!preferred) return null;
    const merchant = await this.deps.merchants.findById(preferred);
    // 只认能力标记：category 表示「是什么店」，不代表「能不能接代搜」。
    const dispatchable = (merchant?.featureTags ?? []).includes('internal:dispatchable');
    if (!merchant || merchant.status !== 'active' || !dispatchable) {
      throw new KttError('KTT_1003', '履约商家不存在或不可接代搜', { merchantId: preferred });
    }
    return merchant;
  }

  /** GET /shopping-orders/:id。 */
  async getOrderForVisitor(input: { visitorId: string; orderId: string }): Promise<ShoppingOrderRecord> {
    const order = await this.deps.orders.findById(input.orderId);
    if (!order) throw new KttError('KTT_1003', '代搜订单不存在');
    if (order.visitorId !== input.visitorId) throw new KttError('KTT_1002', '资源不属于当前访客');
    return order;
  }

  /** GET /shopping-orders/:id：订单 + 报价 + 派单。 */
  async getDetailForVisitor(input: { visitorId: string; orderId: string }): Promise<{
    order: ShoppingOrderRecord;
    quote: ShoppingQuoteRecord | null;
    dispatchTask: DispatchTaskRecord | null;
  }> {
    const order = await this.getOrderForVisitor(input);
    const [quote, dispatchTask] = await Promise.all([
      this.deps.quotes.findById(order.shoppingQuoteId),
      this.deps.dispatch.findByOrderId(order.id),
    ]);
    return { order, quote, dispatchTask };
  }

  /** 支付成功结算（PaymentService -> BusinessOrderSettlementPort）。 */
  async markPaid(input: { orderId: string }): Promise<ShoppingOrderRecord> {
    const order = await this.deps.orders.findById(input.orderId);
    if (!order) throw new KttError('KTT_1003', '代搜订单不存在');
    if (order.status === 'paid' || BEYOND_PAID.includes(order.status)) return order;
    let current = order;
    if (current.status === 'pending_quote') {
      current = (await this.transition(current, 'pending_payment', ['pending_quote'])) ?? current;
    }
    const paid = await this.transition(current, 'paid', ['pending_payment']);
    if (!paid) throw new KttError('KTT_2003', '当前订单状态不允许支付', { status: current.status, to: 'paid' });
    return paid;
  }

  async markRefunded(input: { orderId: string }): Promise<ShoppingOrderRecord> {
    const order = await this.deps.orders.findById(input.orderId);
    if (!order) throw new KttError('KTT_1003', '代搜订单不存在');
    if (order.status === 'refunded') return order;
    const refunded = await this.transition(order, 'refunded', ['refund_pending']);
    if (!refunded) throw new KttError('KTT_2003', '当前订单状态不允许退款完成', { status: order.status });
    return refunded;
  }

  /** PATCH /merchant/shopping-orders/:id/status：履约状态机 + 乐观锁。 */
  async merchantUpdateStatus(input: {
    merchantId: string;
    orderId: string;
    status: ShoppingOrderStatus;
    externalPurchaseNo?: string | null;
    version: number;
  }): Promise<ShoppingOrderRecord> {
    const order = await this.deps.orders.findById(input.orderId);
    if (!order) throw new KttError('KTT_1003', '代搜订单不存在');
    if (order.fulfillerMerchantId !== input.merchantId) throw new KttError('KTT_1002', '资源不属于当前商家');
    assertOrderTransition(order.status, input.status);
    const updated = await this.deps.orders.updateStatusOptimistic({
      id: order.id,
      expectedVersion: input.version,
      fromStatuses: [order.status],
      status: input.status,
      patch: { externalPurchaseNo: input.externalPurchaseNo ?? order.externalPurchaseNo },
      at: this.deps.clock.now(),
    });
    if (!updated) {
      const reloaded = await this.deps.orders.findById(order.id);
      if (!reloaded) throw new KttError('KTT_1003', '代搜订单不存在');
      if (reloaded.status !== order.status) {
        throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: reloaded.status, to: input.status });
      }
      throw new KttError('KTT_1005', '资源版本冲突，请刷新后重试', { expected: input.version, actual: reloaded.version });
    }
    if (input.status === 'delivered') await this.completeFulfillment(updated);
    return updated;
  }

  /** POST /shopping-orders/:id/confirm-delivery：已 delivered 时重复成功。 */
  /**
   * 未付款取消：仅 pending_payment / pending_quote 允许，已取消幂等返回。
   * 已支付订单必须走退款流程，不允许直接取消。
   */
  async cancelOrderForVisitor(input: {
    visitorId: string;
    orderId: string;
    reasonCode?: string | null;
  }): Promise<ShoppingOrderRecord> {
    const order = await this.getOrderForVisitor({ visitorId: input.visitorId, orderId: input.orderId });
    if (order.status === 'cancelled') return order;
    if (order.status !== 'pending_payment' && order.status !== 'pending_quote') {
      throw new KttError('KTT_2003', '已支付订单不可直接取消，请走退款流程', { status: order.status });
    }
    const now = this.deps.clock.now();
    const updated = await this.deps.orders.updateStatusOptimistic({
      id: order.id,
      expectedVersion: order.version,
      fromStatuses: [order.status],
      status: 'cancelled',
      at: now,
    });
    if (!updated) {
      const reloaded = await this.deps.orders.findById(order.id);
      if (reloaded && reloaded.status === 'cancelled') return reloaded;
      throw new KttError('KTT_1005', '资源版本冲突，请刷新后重试');
    }
    const task = await this.deps.dispatch.findByOrderId(order.id);
    if (task && task.status !== 'completed' && task.status !== 'cancelled') {
      await this.deps.dispatch.updateOptimistic({
        id: task.id,
        fromStatuses: [task.status],
        status: 'cancelled',
        at: now,
      });
    }
    await this.deps.requests.updateStatus({
      id: order.shoppingRequestId,
      fromStatuses: ['clarifying', 'searching', 'quoted', 'selected', 'dispatched'],
      status: 'cancelled',
      at: now,
    });
    await this.deps.audit?.append({
      actorType: 'visitor',
      actorId: order.visitorId,
      action: 'shopping.order.cancel',
      resourceType: 'shopping_order',
      resourceId: order.id,
      requestId: null,
      ipHash: null,
      beforeData: { status: order.status },
      afterData: { status: 'cancelled', reasonCode: input.reasonCode ?? null },
    });
    return updated;
  }

  async confirmDelivery(input: { visitorId: string; orderId: string }): Promise<ShoppingOrderRecord> {
    const order = await this.getOrderForVisitor({ visitorId: input.visitorId, orderId: input.orderId });
    if (order.status === 'delivered') return order;
    assertOrderTransition(order.status, 'delivered');
    const updated = await this.deps.orders.updateStatusOptimistic({
      id: order.id,
      expectedVersion: order.version,
      fromStatuses: [order.status],
      status: 'delivered',
      at: this.deps.clock.now(),
    });
    if (!updated) {
      const reloaded = await this.deps.orders.findById(order.id);
      if (reloaded && reloaded.status === 'delivered') return reloaded;
      throw new KttError('KTT_1005', '资源版本冲突，请刷新后重试');
    }
    await this.completeFulfillment(updated);
    return updated;
  }

  private transition(
    order: ShoppingOrderRecord,
    status: ShoppingOrderStatus,
    fromStatuses: ShoppingOrderStatus[],
  ): Promise<ShoppingOrderRecord | null> {
    return this.deps.orders.updateStatusOptimistic({
      id: order.id,
      expectedVersion: order.version,
      fromStatuses,
      status,
      at: this.deps.clock.now(),
    });
  }

  private async completeFulfillment(order: ShoppingOrderRecord): Promise<void> {
    const task = await this.deps.dispatch.findByOrderId(order.id);
    if (task && (task.status === 'accepted' || task.status === 'in_progress')) {
      await this.deps.dispatch.updateOptimistic({
        id: task.id,
        fromStatuses: ['accepted', 'in_progress'],
        status: 'completed',
        patch: { completedAt: this.deps.clock.now() },
        at: this.deps.clock.now(),
      });
    }
    await this.deps.requests.updateStatus({
      id: order.shoppingRequestId,
      fromStatuses: ['dispatched', 'selected'],
      status: 'closed',
      at: this.deps.clock.now(),
    });
  }
}

const BEYOND_PAID: readonly ShoppingOrderStatus[] = [
  'merchant_ordering',
  'shipped_to_merchant',
  'received_by_merchant',
  'ready_for_pickup',
  'delivered',
  'refund_pending',
  'refunded',
];
