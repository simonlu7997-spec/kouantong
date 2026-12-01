/**
 * @ktt/domain-stay / application / hotel-order-service —— 住宿订单状态机、超时释放与商家确认
 * （ARCH_SPEC Task 10 / §7.3 / §7.4 / §7.7 / §10.5）
 *
 * 库存占用/释放复用 InventoryService（数据库层行锁 + 条件更新）；
 * 超时释放走 job_queue（@ktt/jobs 的 FOR UPDATE SKIP LOCKED 领取）。
 */
import { KttError } from '@ktt/contracts';
import type { JobQueuePort } from '@ktt/jobs';
import { enumerateNights, generateOrderNo } from '../domain/dates.ts';
import { assertTransition } from '../domain/order-status.ts';
import type { InventoryService } from './inventory-service.ts';
import type {
  AuditRepositoryPort,
  ClockPort,
  ContactProtectorPort,
  HotelOrderListFilter,
  HotelOrderPage,
  HotelOrderRecord,
  HotelOrderRepositoryPort,
  HotelOrderStatus,
  HotelOrderUnitOfWorkPort,
  IdGeneratorPort,
  RatePlanRecord,
  RatePlanRepositoryPort,
  RoomTypeRepositoryPort,
} from '../ports/index.ts';

export const HOTEL_ORDER_EXPIRE_JOB = 'hotel_order_expire';
/** 到店现付：商家确认超时释放（未支付、未确认即取消并还房）。 */
export const HOTEL_ORDER_CONFIRM_EXPIRE_JOB = 'hotel_order_confirm_expire';
/** 离店日已过 → 自动完成（P2-06）；由每日作业触发。 */
export const HOTEL_ORDER_AUTO_COMPLETE_JOB = 'hotel_order_auto_complete';
/**
 * 退款作业（P0-1）：订单进入 refund_pending 后必须由该作业真正调用支付渠道退款。
 * 与 @ktt/domain-payment 的 HOTEL_ORDER_REFUND_JOB_TYPE 必须一致（apps/api 有断言测试）。
 */
export const HOTEL_ORDER_REFUND_JOB = 'hotel_order_refund';
export const DEFAULT_HOLD_MINUTES = 15;
/** 平台佣金率（§6.2 hotel_orders.commission_rate）；后续由运营配置覆盖。 */
export const DEFAULT_COMMISSION_RATE = 0.1;

export interface HotelOrderDeps {
  orders: HotelOrderRepositoryPort;
  inventory: InventoryService;
  roomTypes: RoomTypeRepositoryPort;
  jobs: JobQueuePort;
  audit: AuditRepositoryPort;
  contacts?: ContactProtectorPort | null;
  clock: ClockPort;
  ids: IdGeneratorPort;
  holdMinutes?: number;
  /** 到店现付的商家确认时限（分钟）；Q4 默认 2 小时。 */
  confirmSlaMinutes?: number;
  commissionRate?: number;
  /** V2 价格方案；缺省时按旧口径（房型日价）建单，兼容既有调用方与测试。 */
  ratePlans?: RatePlanRepositoryPort;
  /** 事务边界（P1-1）：占房 + 建单 + 过期任务入队同事务。缺省就地执行（兼容既有单元测试）。 */
  uow?: HotelOrderUnitOfWorkPort;
}

export interface HotelOrderCreateCommand {
  visitorId: string;
  roomTypeId: string;
  checkIn: string;
  checkOut: string;
  guestCount: number;
  roomCount: number;
  contactName?: string | null;
  contactPhone?: string | null;
  specialRequests?: string | null;
  /** V2：价格方案；不传则沿用旧口径（房型日价）。 */
  ratePlanId?: string | null;
  /** 预计到店时间 HH:MM。 */
  arrivalTime?: string | null;
  source?: 'self' | 'assisted';
}

export interface StaffMeta {
  actorId: string;
  requestId: string | null;
  ipHash: string | null;
}

export class HotelOrderService {
  readonly deps: HotelOrderDeps;

  constructor(deps: HotelOrderDeps) {
    this.deps = deps;
  }

  private holdMinutes(): number {
    return this.deps.holdMinutes ?? DEFAULT_HOLD_MINUTES;
  }

  private commissionRate(): number {
    return this.deps.commissionRate ?? DEFAULT_COMMISSION_RATE;
  }

  /** V2：读取并校验价格方案（归属、状态、晚数限制）。 */
  private async loadActivePlan(
    planId: string,
    roomType: { id: string; merchantId: string },
    nights: number,
  ): Promise<RatePlanRecord> {
    const repository = this.deps.ratePlans;
    if (!repository) throw new KttError('KTT_1000', '价格方案能力未装配');
    const plan = await repository.findById(planId);
    if (!plan || plan.status !== 'active') throw new KttError('KTT_1003', '价格方案不存在');
    if (plan.roomTypeId !== roomType.id || plan.merchantId !== roomType.merchantId) {
      throw new KttError('KTT_1000', '价格方案与房型不匹配', { planId });
    }
    if (nights < plan.minNights || (plan.maxNights !== null && nights > plan.maxNights)) {
      throw new KttError('KTT_1000', '入住晚数不符合价格方案', { nights, minNights: plan.minNights, maxNights: plan.maxNights });
    }
    return plan;
  }

  /** POST /hotel-orders：占用库存并创建 15 分钟支付窗口。 */
  async createOrder(command: HotelOrderCreateCommand): Promise<HotelOrderRecord> {
    const roomType = await this.deps.roomTypes.findById(command.roomTypeId);
    if (!roomType || roomType.status !== 'active') throw new KttError('KTT_1003', '房型不存在');
    const dates = enumerateNights(command.checkIn, command.checkOut);
    const nights = dates.length;

    const plan = command.ratePlanId
      ? await this.loadActivePlan(command.ratePlanId, roomType, nights)
      : null;
    const adjustmentFen = plan?.priceAdjustmentFen ?? 0;
    const payAtHotel = plan?.paymentMode === 'pay_at_hotel';

    const now = this.deps.clock.now();
    // 在线分账：15 分钟支付窗口；到店现付：不进支付，改等商家确认（默认 2 小时）。
    const holdExpiresAt = payAtHotel ? null : new Date(now.getTime() + this.holdMinutes() * 60000);
    const confirmSlaMinutes = this.deps.confirmSlaMinutes ?? 120;
    const merchantConfirmationExpiresAt = payAtHotel
      ? new Date(now.getTime() + confirmSlaMinutes * 60000)
      : null;

    const contactPhoneCiphertext =
      command.contactPhone && this.deps.contacts ? this.deps.contacts.protect(command.contactPhone).ciphertext : null;

    // P1-1：价格读取 + 占房 + 建单 + 过期任务入队放进同一事务。
    // 读价与占房之间不再有时间窗，避免期间改价导致实收与当前价不一致。
    return this.unitOfWork().run(async (scope) => {
      const inventoryRows = await scope.inventory.listRange({
        merchantId: roomType.merchantId,
        roomTypeId: roomType.id,
        from: dates[0] ?? command.checkIn,
        to: dates[dates.length - 1] ?? command.checkOut,
      });
      const priceByDate = new Map(inventoryRows.map((row) => [row.inventoryDate, row.priceFen]));
      const missing = dates.filter((date) => !priceByDate.has(date));
      if (missing.length > 0) throw new KttError('KTT_2001', '房态不足', { dates: missing });

      // 逐晚价 = 日库存价 + 方案调整价；任一晚为负说明方案配置有问题，整单拒绝。
      const nightlyDetail = dates.map((date) => {
        const basePriceFen = priceByDate.get(date) ?? 0;
        return { date, basePriceFen, adjustmentFen, priceFen: basePriceFen + adjustmentFen };
      });
      if (nightlyDetail.some((night) => night.priceFen < 0)) {
        throw new KttError('KTT_1000', '价格方案调整价导致负价', { ratePlanId: plan?.id ?? null });
      }
      const perRoomAmountFen = nightlyDetail.reduce((sum, night) => sum + night.priceFen, 0);
      const roomAmountFen = perRoomAmountFen * command.roomCount;
      const nightlyPriceFen = Math.floor(roomAmountFen / (nights * command.roomCount));
      const depositFen = roomType.depositFen * command.roomCount;
      const commissionRate = this.commissionRate();
      // 整数基点计算，避免浮点乘法在边界上少 1 分。
      const commissionBps = Math.round(commissionRate * 10_000);
      const commissionFen = Math.floor((roomAmountFen * commissionBps) / 10_000);
      const totalPayableFen = roomAmountFen + depositFen;
      // 下单当刻固化逐日房价：后续改价不影响既有订单的展示与对账。
      const priceSnapshot = nightlyDetail.map((night) => ({ date: night.date, priceFen: night.priceFen }));
      // V2：规则与价格全量快照；后续改方案不影响历史订单解释与退款计算。
      const offerSnapshot = plan
        ? {
            ratePlanId: plan.id,
            ratePlanCode: plan.code,
            mealType: plan.mealType,
            breakfastCount: plan.breakfastCount,
            cancellationPolicyCode: plan.cancellationPolicyCode,
            paymentMode: plan.paymentMode,
            currency: 'CNY',
            roomCount: command.roomCount,
            guestCount: command.guestCount,
            nightly: nightlyDetail,
            roomAmountFen,
            depositFen,
            totalPayableFen,
            rulesVersion: 'v2-2026-11-17',
          }
        : null;
      const cancellationPolicySnapshot = plan
        ? { code: plan.cancellationPolicyCode, rulesVersion: 'v2-2026-11-17' }
        : null;

      await scope.inventory.hold({ roomTypeId: roomType.id, dates, roomCount: command.roomCount });
      let order: HotelOrderRecord;
      try {
        order = await scope.orders.create({
          orderNo: generateOrderNo(now, this.deps.ids.next().replace(/-/g, '').slice(0, 8)),
          visitorId: command.visitorId,
          merchantId: roomType.merchantId,
          roomTypeId: roomType.id,
          checkInDate: command.checkIn,
          checkOutDate: command.checkOut,
          guestCount: command.guestCount,
          roomCount: command.roomCount,
          nightlyPriceFen,
          roomAmountFen,
          depositFen,
          commissionRate,
          commissionFen,
          totalPayableFen,
          priceSnapshot,
          status: payAtHotel ? 'pending_merchant_confirmation' : 'pending_payment',
          holdExpiresAt,
          contactName: command.contactName ?? null,
          contactPhoneCiphertext,
          specialRequests: command.specialRequests ?? null,
          ratePlanId: plan?.id ?? null,
          paymentMode: plan?.paymentMode ?? null,
          source: command.source ?? 'self',
          offerSnapshot,
          cancellationPolicySnapshot,
          arrivalTime: command.arrivalTime ?? null,
          merchantConfirmationExpiresAt,
          amountDueAtHotelFen: payAtHotel ? totalPayableFen : 0,
        });
      } catch (error) {
        // 兼容非事务 uow：失败时补偿释放（事务分支下由回滚兜底，净效果一致）。
        await scope.inventory.release({ roomTypeId: roomType.id, dates, roomCount: command.roomCount });
        throw error;
      }
      await scope.jobs.enqueue({
        jobType: payAtHotel ? HOTEL_ORDER_CONFIRM_EXPIRE_JOB : HOTEL_ORDER_EXPIRE_JOB,
        payload: { orderId: order.id },
        runAt: (payAtHotel ? merchantConfirmationExpiresAt : holdExpiresAt) ?? now,
        dedupeKey: order.id,
        maxAttempts: 3,
        priority: 50,
      });
      return order;
    });
  }

  /** 住宿事务边界；缺省就地执行（保持既有单元测试兼容）。 */
  private unitOfWork(): HotelOrderUnitOfWorkPort {
    return (
      this.deps.uow ?? {
        run: (fn) =>
          fn({
            orders: this.deps.orders,
            inventory: this.deps.inventory,
            jobs: this.deps.jobs,
            audit: this.deps.audit,
          }),
      }
    );
  }

  /** GET /hotel-orders/:id（仅本人）。 */
  async getOrderForVisitor(input: { visitorId: string; orderId: string }): Promise<HotelOrderRecord> {
    const order = await this.requireOrder(input.orderId);
    if (order.visitorId !== input.visitorId) {
      throw new KttError('KTT_1002', '权限不足或资源不属于当前用户');
    }
    return order;
  }

  /** GET /merchant/hotel/orders。 */
  async listMerchantOrders(
    input: { merchantId: string } & Omit<HotelOrderListFilter, 'merchantId' | 'visitorId'>,
  ): Promise<HotelOrderPage> {
    const filter: HotelOrderListFilter = { merchantId: input.merchantId };
    if (input.statuses) filter.statuses = input.statuses;
    if (input.from) filter.from = input.from;
    if (input.to) filter.to = input.to;
    if (input.cursor !== undefined) filter.cursor = input.cursor;
    if (input.pageSize !== undefined) filter.pageSize = input.pageSize;
    return this.deps.orders.list(filter);
  }

  /**
   * 支付成功（供 Task 11 的支付回调调用）：pending_payment -> paid，
   * 并将 held_rooms 转为已售（§6.3 规则 2）。
   */
  async markPaid(input: { orderId: string }): Promise<HotelOrderRecord> {
    const order = await this.requireOrder(input.orderId);
    if (order.status === 'paid') return order;
    if (order.status !== 'pending_payment') {
      throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'paid' });
    }
    const updated = await this.deps.orders.updateStatusOptimistic({
      id: order.id,
      expectedVersion: order.version,
      fromStatuses: ['pending_payment'],
      status: 'paid',
      patch: { holdExpiresAt: null },
      at: this.deps.clock.now(),
    });
    if (!updated) throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'paid' });
    await this.deps.inventory.confirmSale({
      roomTypeId: order.roomTypeId,
      dates: this.nightsOf(order),
      roomCount: order.roomCount,
    });
    return updated;
  }

  /**
   * 退款成功（供 Task 11 支付域回调）：refund_pending -> refunded（§7.7）。
   * 库存已在取消/拒绝时按原日期归还，这里只做状态收口。
   */
  async markRefunded(input: { orderId: string }): Promise<HotelOrderRecord> {
    const order = await this.requireOrder(input.orderId);
    if (order.status === 'refunded') return order;
    if (order.status !== 'refund_pending') {
      throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'refunded' });
    }
    const updated = await this.deps.orders.updateStatusOptimistic({
      id: order.id,
      expectedVersion: order.version,
      fromStatuses: ['refund_pending'],
      status: 'refunded',
      at: this.deps.clock.now(),
    });
    if (!updated) throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'refunded' });
    await this.deps.audit.append({
      actorType: 'system',
      actorId: null,
      action: 'hotel_order.refunded',
      resourceType: 'hotel_order',
      resourceId: order.id,
      requestId: null,
      ipHash: null,
      beforeData: { status: order.status },
      afterData: { status: 'refunded' },
    });
    return updated;
  }

  /**
   * POST /hotel-orders/:id/cancel —— 用户主动取消（P0-15）。
   * 未支付：直接取消并释放库存；已支付/已确认：转 refund_pending 并入队退款作业。
   * 重复取消幂等返回；终态直接返回不改版本。
   */
  async cancelByVisitor(input: {
    visitorId: string;
    orderId: string;
    reasonCode: string;
  }): Promise<HotelOrderRecord> {
    const order = await this.getOrderForVisitor({ visitorId: input.visitorId, orderId: input.orderId });
    if (['cancelled', 'refund_pending', 'refunded', 'expired'].includes(order.status)) return order;

    let target: HotelOrderStatus;
    if (order.status === 'pending_payment' || order.status === 'pending_merchant_confirmation') {
      target = 'cancelled';
    } else if (order.status === 'paid' || order.status === 'merchant_confirmed') {
      target = 'refund_pending';
    } else {
      throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'cancelled' });
    }
    assertTransition(order.status, target);

    const now = this.deps.clock.now();
    const updated = await this.unitOfWork().run(async (scope) => {
      const next = await scope.orders.updateStatusOptimistic({
        id: order.id,
        expectedVersion: order.version,
        fromStatuses: [order.status],
        status: target,
        patch: { holdExpiresAt: null },
        at: now,
      });
      if (!next) throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: target });
      if (target === 'cancelled') {
        await scope.inventory.release({
          roomTypeId: order.roomTypeId,
          dates: this.nightsOf(order),
          roomCount: order.roomCount,
        });
      }
      await scope.audit.append({
        actorType: 'visitor',
        actorId: input.visitorId,
        action: 'hotel_order.cancel',
        resourceType: 'hotel_order',
        resourceId: next.id,
        requestId: null,
        ipHash: null,
        beforeData: { status: order.status, version: order.version },
        afterData: { status: next.status, version: next.version, reasonCode: input.reasonCode },
      });
      return next;
    });
    if (target === 'refund_pending') await this.enqueueRefund(updated, input.reasonCode);
    return updated;
  }

  /** POST /merchant/hotel/orders/:id/confirm（重复同决定成功）。 */
  async merchantConfirm(
    input: { merchantId: string; orderId: string; accepted: boolean; reason?: string } & StaffMeta,
  ): Promise<HotelOrderRecord> {
    const order = await this.requireMerchantOrder(input.merchantId, input.orderId);
    const now = this.deps.clock.now();

    if (input.accepted) {
      if (order.status === 'merchant_confirmed' || order.status === 'checked_in' || order.status === 'completed') {
        return order;
      }
      if (order.status !== 'paid') {
        throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'merchant_confirmed' });
      }
      const updated = await this.deps.orders.updateStatusOptimistic({
        id: order.id,
        expectedVersion: order.version,
        fromStatuses: ['paid'],
        status: 'merchant_confirmed',
        at: now,
      });
      if (!updated) throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'merchant_confirmed' });
      await this.auditStaff(input, 'merchant.hotel_order.confirm', order, updated);
      return updated;
    }

    if (['cancelled', 'refund_pending', 'refunded'].includes(order.status)) return order;

    let target: HotelOrderStatus;
    if (order.status === 'pending_payment') target = 'cancelled';
    else if (order.status === 'paid' || order.status === 'merchant_confirmed') target = 'refund_pending';
    else throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'cancelled' });

    assertTransition(order.status, target);
    // P2-2：状态迁移 + 库存释放 + 审计同一事务。
    const updated = await this.unitOfWork().run(async (scope) => {
      const next = await scope.orders.updateStatusOptimistic({
        id: order.id,
        expectedVersion: order.version,
        fromStatuses: [order.status],
        status: target,
        at: now,
      });
      if (!next) throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: target });
      if (target === 'cancelled') {
        await scope.inventory.release({
          roomTypeId: order.roomTypeId,
          dates: this.nightsOf(order),
          roomCount: order.roomCount,
        });
      }
      await scope.audit.append({
        actorType: 'staff',
        actorId: input.actorId,
        action: 'merchant.hotel_order.reject',
        resourceType: 'hotel_order',
        resourceId: next.id,
        requestId: input.requestId,
        ipHash: input.ipHash,
        beforeData: { status: order.status, version: order.version },
        afterData: { status: next.status, version: next.version },
      });
      return next;
    });
    // P0-1：进入退款中必须真正触发退款，否则订单永远停在 refund_pending。
    if (target === 'refund_pending') await this.enqueueRefund(updated, input.reason);
    return updated;
  }

  /** POST /merchant/hotel/orders/:id/check-in（重复登记成功）。 */
  async merchantCheckIn(
    input: { merchantId: string; orderId: string; checkedInAt: string } & StaffMeta,
  ): Promise<HotelOrderRecord> {
    const order = await this.requireMerchantOrder(input.merchantId, input.orderId);
    if (order.status === 'checked_in' || order.status === 'completed') return order;
    if (order.status !== 'merchant_confirmed') {
      throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'checked_in' });
    }
    const updated = await this.deps.orders.updateStatusOptimistic({
      id: order.id,
      expectedVersion: order.version,
      fromStatuses: ['merchant_confirmed'],
      status: 'checked_in',
      at: this.deps.clock.now(),
    });
    if (!updated) throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'checked_in' });
    await this.auditStaff(input, 'merchant.hotel_order.check_in', order, updated);
    return updated;
  }

  /**
   * POST /merchant/hotel/orders/:id/check-out —— 商家登记离店（P0-11）。
   * checked_in -> completed，记录离店时间与押金处理方式；重复调用幂等返回当前订单。
   * 押金只登记枚举（线下退还/线下补收/无押金），不落任何支付凭据。
   */
  async merchantCheckOut(
    input: {
      merchantId: string;
      orderId: string;
      checkedOutAt?: string | null;
      depositDisposition: 'none' | 'refunded_offline' | 'charged_offline';
      note?: string | null;
    } & StaffMeta,
  ): Promise<HotelOrderRecord> {
    const order = await this.requireMerchantOrder(input.merchantId, input.orderId);
    if (order.status === 'completed') return order;
    if (order.status !== 'checked_in') {
      throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'completed' });
    }
    assertTransition(order.status, 'completed');
    const at = input.checkedOutAt ? new Date(input.checkedOutAt) : this.deps.clock.now();
    if (!Number.isFinite(at.getTime())) throw new KttError('KTT_1000', '离店时间格式非法');
    const updated = await this.deps.orders.updateStatusOptimistic({
      id: order.id,
      expectedVersion: order.version,
      fromStatuses: ['checked_in'],
      status: 'completed',
      patch: { checkedOutAt: at },
      at: this.deps.clock.now(),
    });
    if (!updated) throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'completed' });
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: input.actorId,
      action: 'merchant.hotel_order.check_out',
      resourceType: 'hotel_order',
      resourceId: order.id,
      requestId: input.requestId,
      ipHash: input.ipHash,
      beforeData: { status: order.status },
      afterData: {
        status: 'completed',
        depositDisposition: input.depositDisposition,
        checkedOutAt: at.toISOString(),
        noteLength: input.note ? input.note.length : 0,
      },
    });
    return updated;
  }

  /**
   * POST /admin/hotel-orders/:id/override —— 运营强力干预（ARCH_SPEC §7.5 / §7.7，强审计）。
   * confirm: paid -> merchant_confirmed；cancel: pending_payment -> cancelled（释放库存），
   * paid | merchant_confirmed -> refund_pending；refund: paid | merchant_confirmed -> refund_pending，
   * refund_pending -> refunded（运营确认退款完成）。重复相同决定幂等成功；非法迁移 KTT_2003。
   */
  async adminOverride(
    input: { orderId: string; action: 'confirm' | 'cancel' | 'refund'; reason: string } & StaffMeta,
  ): Promise<HotelOrderRecord> {
    const order = await this.requireOrder(input.orderId);
    const now = this.deps.clock.now();

    if (input.action === 'confirm') {
      if (order.status === 'merchant_confirmed' || order.status === 'checked_in' || order.status === 'completed') {
        return order;
      }
      if (order.status !== 'paid') {
        throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'merchant_confirmed' });
      }
      const updated = await this.deps.orders.updateStatusOptimistic({
        id: order.id,
        expectedVersion: order.version,
        fromStatuses: ['paid'],
        status: 'merchant_confirmed',
        at: now,
      });
      if (!updated) throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'merchant_confirmed' });
      await this.auditAdmin(input, order, updated, 'admin.hotel_order.override.confirm', input.reason);
      return updated;
    }

    if (order.status === 'cancelled' || order.status === 'refunded' || order.status === 'refund_pending') {
      if (input.action === 'refund' && order.status === 'refund_pending') {
        // P0-8：refunded 只能由支付渠道确认（验签通知或渠道查询）驱动。
        // 运营点击「退款」= 请求退款（幂等入队），不得直接把订单写成已退款。
        await this.enqueueRefund(order, input.reason);
        await this.deps.audit.append({
          actorType: 'staff',
          actorId: input.actorId,
          action: 'admin.hotel_order.refund_requested',
          resourceType: 'hotel_order',
          resourceId: order.id,
          requestId: input.requestId,
          ipHash: input.ipHash,
          beforeData: { status: order.status, version: order.version },
          afterData: { status: order.status, refundJob: HOTEL_ORDER_REFUND_JOB },
        });
        return order;
      }
      return order;
    }

    let target: HotelOrderStatus;
    if (input.action === 'cancel') {
      if (order.status === 'pending_payment') target = 'cancelled';
      else if (order.status === 'paid' || order.status === 'merchant_confirmed') target = 'refund_pending';
      else throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'cancelled' });
    } else {
      if (order.status !== 'paid' && order.status !== 'merchant_confirmed') {
        throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: 'refund_pending' });
      }
      target = 'refund_pending';
    }

    assertTransition(order.status, target);
    // P2-2：状态迁移 + 库存释放 + 审计同一事务（运营取消同一窗口）。
    const updated = await this.unitOfWork().run(async (scope) => {
      const next = await scope.orders.updateStatusOptimistic({
        id: order.id,
        expectedVersion: order.version,
        fromStatuses: [order.status],
        status: target,
        at: now,
      });
      if (!next) throw new KttError('KTT_2003', '当前订单状态不允许该操作', { from: order.status, to: target });
      if (target === 'cancelled') {
        await scope.inventory.release({
          roomTypeId: order.roomTypeId,
          dates: this.nightsOf(order),
          roomCount: order.roomCount,
        });
      }
      await scope.audit.append({
        actorType: 'staff',
        actorId: input.actorId,
        action: 'admin.hotel_order.override.' + input.action,
        resourceType: 'hotel_order',
        resourceId: next.id,
        requestId: input.requestId,
        ipHash: input.ipHash,
        beforeData: { status: order.status, version: order.version, reason: input.reason ?? null },
        afterData: { status: next.status, version: next.version },
      });
      return next;
    });
    // P0-1：运营取消已支付订单同样必须触发真实退款。
    if (target === 'refund_pending') await this.enqueueRefund(updated, input.reason);
    return updated;
  }

  /**
   * 入队退款作业（P0-1）：dedupeKey 按订单隔离，重复触发不会重复入队；
   * 作业内部对「已退款 / 不可退款」均应幂等跳过。
   */
  private async enqueueRefund(order: HotelOrderRecord, reason?: string): Promise<void> {
    await this.deps.jobs.enqueue({
      jobType: HOTEL_ORDER_REFUND_JOB,
      payload: { orderId: order.id, reason: reason ?? null },
      dedupeKey: 'hotel-refund:' + order.id,
    });
  }

  private async auditAdmin(
    meta: StaffMeta,
    before: HotelOrderRecord,
    after: HotelOrderRecord,
    action: string,
    reason?: string,
  ): Promise<void> {
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: meta.actorId,
      action,
      resourceType: 'hotel_order',
      resourceId: after.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      beforeData: { status: before.status, version: before.version },
      afterData: { status: after.status, version: after.version, reason: reason ?? null },
    });
  }

  /** 由 job 触发：释放单个已超时未支付订单（幂等）。 */
  async expireOrder(orderId: string): Promise<boolean> {
    const order = await this.deps.orders.findById(orderId);
    if (!order || order.status !== 'pending_payment') return false;
    if (order.holdExpiresAt && order.holdExpiresAt.getTime() > this.deps.clock.now().getTime()) return false;
    // P2-2：状态迁移、库存释放、审计必须同一事务——否则订单终态了但房间永久被占用。
    return this.unitOfWork().run(async (scope) => {
      const updated = await scope.orders.updateStatusOptimistic({
        id: order.id,
        expectedVersion: order.version,
        fromStatuses: ['pending_payment'],
        status: 'expired',
        patch: { holdExpiresAt: null },
        at: this.deps.clock.now(),
      });
      if (!updated) return false;
      await scope.inventory.release({
        roomTypeId: order.roomTypeId,
        dates: this.nightsOf(order),
        roomCount: order.roomCount,
      });
      await scope.audit.append({
        actorType: 'system',
        actorId: null,
        action: 'hotel_order.expire',
        resourceType: 'hotel_order',
        resourceId: order.id,
        requestId: null,
        ipHash: null,
        beforeData: { status: order.status },
        afterData: { status: 'expired' },
      });
      return true;
    });
  }

  /** 扫描并释放全部到期订单（供定时任务/巡检调用）。 */
  /**
   * 到店现付的商家确认超时（P0-08）：未确认即取消并释放库存。
   * 幂等：重复执行时订单已不是 pending_merchant_confirmation，直接返回 false。
   */
  async expireUnconfirmedOrder(orderId: string): Promise<boolean> {
    const order = await this.deps.orders.findById(orderId);
    if (!order || order.status !== 'pending_merchant_confirmation') return false;
    const deadline = order.merchantConfirmationExpiresAt;
    const now = this.deps.clock.now();
    if (deadline && deadline.getTime() > now.getTime()) return false;

    return this.unitOfWork().run(async (scope) => {
      const updated = await scope.orders.updateStatusOptimistic({
        id: order.id,
        expectedVersion: order.version,
        fromStatuses: ['pending_merchant_confirmation'],
        status: 'cancelled',
        patch: { holdExpiresAt: null },
        at: now,
      });
      if (!updated) return false;
      await scope.inventory.release({
        roomTypeId: order.roomTypeId,
        dates: this.nightsOf(order),
        roomCount: order.roomCount,
      });
      await scope.audit.append({
        actorType: 'system',
        actorId: null,
        action: 'hotel_order.confirm_expire',
        resourceType: 'hotel_order',
        resourceId: order.id,
        requestId: null,
        ipHash: null,
        beforeData: { status: order.status },
        afterData: { status: 'cancelled', reason: 'merchant_confirm_timeout' },
      });
      return true;
    });
  }

  /**
   * 已入住且离店日已过 → 自动完成（P2-06）。
   * 幂等：状态条件更新失败即跳过；不释放库存（已确认售出）。
   */
  async autoCompleteDueOrders(limit = 50): Promise<number> {
    const now = this.deps.clock.now();
    const candidates = await this.deps.orders.listCheckedInPastCheckout({ at: now, limit });
    let completed = 0;
    for (const order of candidates) {
      const updated = await this.deps.orders.updateStatusOptimistic({
        id: order.id,
        expectedVersion: order.version,
        fromStatuses: ['checked_in'],
        status: 'completed',
        patch: { checkedOutAt: new Date(order.checkOutDate + 'T12:00:00.000Z') },
        at: now,
      });
      if (!updated) continue;
      await this.deps.audit.append({
        actorType: 'system',
        actorId: null,
        action: 'hotel_order.auto_complete',
        resourceType: 'hotel_order',
        resourceId: order.id,
        requestId: null,
        ipHash: null,
        beforeData: { status: order.status },
        afterData: { status: 'completed', checkOutDate: order.checkOutDate },
      });
      completed += 1;
    }
    return completed;
  }

  async expireDueOrders(limit = 20): Promise<number> {
    const candidates = await this.deps.orders.claimExpired({ at: this.deps.clock.now(), limit });
    let expired = 0;
    for (const order of candidates) {
      if (await this.expireOrder(order.id)) expired += 1;
    }
    return expired;
  }

  private nightsOf(order: HotelOrderRecord): string[] {
    return enumerateNights(order.checkInDate, order.checkOutDate);
  }

  private async requireOrder(orderId: string): Promise<HotelOrderRecord> {
    const order = await this.deps.orders.findById(orderId);
    if (!order) throw new KttError('KTT_1003', '订单不存在');
    return order;
  }

  private async requireMerchantOrder(merchantId: string, orderId: string): Promise<HotelOrderRecord> {
    const order = await this.requireOrder(orderId);
    if (order.merchantId !== merchantId) {
      throw new KttError('KTT_1002', '权限不足或资源不属于当前商家', { orderId });
    }
    return order;
  }

  private async auditStaff(
    meta: StaffMeta,
    action: string,
    before: HotelOrderRecord,
    after: HotelOrderRecord,
  ): Promise<void> {
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: meta.actorId,
      action,
      resourceType: 'hotel_order',
      resourceId: after.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      beforeData: { status: before.status, version: before.version },
      afterData: { status: after.status, version: after.version },
    });
  }
}
