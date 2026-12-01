/**
 * @ktt/domain-shopping / application / dispatch-service —— 派单接受/拒绝（ARCH_SPEC Task 16 / §7.4）。
 *
 * 并发安全：决策用「状态条件 UPDATE」原子抢占（@ktt/db 的 updateOptimistic 传 fromStatuses）。
 * 同一任务并发接受/拒绝只有一个能改变状态；相同决定重复提交幂等成功，不同决定返回 KTT_2003。
 */
import { KttError } from '@ktt/contracts';
import type {
  AuditRepositoryPort,
  ClockPort,
  DispatchStatus,
  DispatchTaskRecord,
  DispatchTaskRepositoryPort,
  MerchantDirectoryPort,
  ShoppingOrderRepositoryPort,
  ShoppingOrderRecord,
} from '../ports/index.ts';

export interface DispatchServiceDeps {
  dispatch: DispatchTaskRepositoryPort;
  orders: ShoppingOrderRepositoryPort;
  /** 派单时要按商家是否绑定支付宝账号重算支付模式。 */
  merchants: MerchantDirectoryPort;
  clock: ClockPort;
  audit?: AuditRepositoryPort;
  /** 派单任务与订单归属必须同一事务：只写一边会让商家看不到订单或状态错位。 */
  uow?: {
    run<T>(
      fn: (scope: {
        dispatch: DispatchTaskRepositoryPort;
        orders: ShoppingOrderRepositoryPort;
      }) => Promise<T>,
    ): Promise<T>;
  };
}

export interface DispatchDecisionCommand {
  merchantId: string;
  dispatchTaskId: string;
  accepted: boolean;
  reason?: string | null;
  actorId: string;
  requestId?: string | null;
}

export interface DispatchDecisionResult {
  task: DispatchTaskRecord;
  shoppingOrder: ShoppingOrderRecord;
}

export interface DispatchListQuery {
  merchantId: string;
  status?: DispatchStatus | null;
  cursor?: string | null;
  pageSize?: number;
}

const DECIDED: readonly DispatchStatus[] = ['accepted', 'rejected', 'completed', 'cancelled'];

export class DispatchService {
  readonly deps: DispatchServiceDeps;

  constructor(deps: DispatchServiceDeps) {
    this.deps = deps;
  }

  /** POST /merchant/dispatch-tasks/:id/accept。 */
  async decide(command: DispatchDecisionCommand): Promise<DispatchDecisionResult> {
    const task = await this.deps.dispatch.findById(command.dispatchTaskId);
    if (!task) throw new KttError('KTT_1003', '派单任务不存在');
    const order = await this.deps.orders.findById(task.shoppingOrderId);
    if (!order) throw new KttError('KTT_1003', '代搜订单不存在');

    const isAssignedToMerchant = task.assignedMerchantId === command.merchantId;
    const isUnassigned = task.assignedMerchantId === null;
    if (!isAssignedToMerchant && !isUnassigned) {
      throw new KttError('KTT_1002', '资源不属于当前商家');
    }

    const target: DispatchStatus = command.accepted ? 'accepted' : 'rejected';
    if (DECIDED.includes(task.status)) {
      if (task.status === target) return { task, shoppingOrder: order };
      throw new KttError('KTT_2003', '派单已完成决策，首次决定生效', {
        from: task.status,
        to: target,
      });
    }

    const now = this.deps.clock.now();
    const updated = await this.deps.dispatch.updateOptimistic({
      id: task.id,
      fromStatuses: ['pending', 'assigned'],
      status: target,
      patch: {
        assignedMerchantId: command.merchantId,
        ...(command.accepted
          ? { acceptedAt: now, rejectionReason: null }
          : { rejectionReason: command.reason ?? 'rejected' }),
      },
      at: now,
    });
    if (!updated) {
      const reloaded = await this.deps.dispatch.findById(task.id);
      if (!reloaded) throw new KttError('KTT_1003', '派单任务不存在');
      if (reloaded.status === target) return { task: reloaded, shoppingOrder: order };
      throw new KttError('KTT_2003', '派单已完成决策，首次决定生效', {
        from: reloaded.status,
        to: target,
      });
    }

    await this.deps.audit?.append({
      actorType: 'staff',
      actorId: command.actorId,
      action: command.accepted ? 'dispatch.accept' : 'dispatch.reject',
      resourceType: 'dispatch_task',
      resourceId: updated.id,
      requestId: command.requestId ?? null,
      ipHash: null,
      beforeData: { status: task.status, merchantId: task.assignedMerchantId },
      afterData: { status: updated.status, merchantId: updated.assignedMerchantId },
    });
    return { task: updated, shoppingOrder: order };
  }


  /**
   * POST /admin/dispatch-tasks/:id/assign —— 运营指派履约商家（ARCH_SPEC §7.5）。
   * 重复相同指派幂等成功；已完成/已取消的任务拒绝（KTT_2003）。
   */
  async assignForAdmin(command: {
    dispatchTaskId: string;
    merchantId: string;
    staffUserId?: string | null;
    dueAt: string;
    actorId: string;
    requestId?: string | null;
  }): Promise<DispatchTaskRecord> {
    const task = await this.deps.dispatch.findById(command.dispatchTaskId);
    if (!task) throw new KttError('KTT_1003', '派单任务不存在');
    const targetStaff = command.staffUserId ?? null;
    const sameAssignment =
      task.assignedMerchantId === command.merchantId && (task.assignedStaffUserId ?? null) === targetStaff;
    if (sameAssignment && ['assigned', 'accepted', 'in_progress', 'completed'].includes(task.status)) {
      return task;
    }
    if (task.status === 'completed' || task.status === 'cancelled') {
      throw new KttError('KTT_2003', '当前派单状态不允许该操作', { from: task.status, to: 'assigned' });
    }
    const dueAt = new Date(command.dueAt);
    if (Number.isNaN(dueAt.getTime())) throw new KttError('KTT_1000', 'dueAt 必须是 ISO 8601 时间');

    // 建单时不再自动绑定履约商（见 resolveFulfiller 注释），
    // 所以「派给商家」是订单第一次拥有归属的时机：任务与订单必须一起写。
    const order = await this.deps.orders.findById(task.shoppingOrderId);
    if (!order) throw new KttError('KTT_1003', '代搜订单不存在');
    const merchant = await this.deps.merchants.findById(command.merchantId);
    if (!merchant) throw new KttError('KTT_1003', '履约商家不存在', { merchantId: command.merchantId });
    const paymentMode = merchant.alipayAccountRef ? 'alipay_split' : 'merchant_direct';

    const applyAssignment = async (scope: {
      dispatch: DispatchTaskRepositoryPort;
      orders: ShoppingOrderRepositoryPort;
    }): Promise<DispatchTaskRecord | null> => {
      const assigned = await scope.dispatch.updateOptimistic({
        id: task.id,
        fromStatuses: ['pending', 'assigned', 'rejected'],
        status: 'assigned',
        patch: { assignedMerchantId: command.merchantId, assignedStaffUserId: targetStaff, dueAt },
        at: this.deps.clock.now(),
      });
      if (!assigned) return null;
      if (order.fulfillerMerchantId !== command.merchantId || order.paymentMode !== paymentMode) {
        await scope.orders.updateStatusOptimistic({
          id: order.id,
          expectedVersion: order.version,
          fromStatuses: [order.status],
          status: order.status,
          patch: { fulfillerMerchantId: command.merchantId, paymentMode },
          at: this.deps.clock.now(),
        });
      }
      return assigned;
    };

    const updated = this.deps.uow
      ? await this.deps.uow.run(applyAssignment)
      : await applyAssignment({ dispatch: this.deps.dispatch, orders: this.deps.orders });

    if (!updated) {
      const reloaded = await this.deps.dispatch.findById(task.id);
      if (
        reloaded &&
        reloaded.assignedMerchantId === command.merchantId &&
        (reloaded.assignedStaffUserId ?? null) === targetStaff
      ) {
        return reloaded;
      }
      throw new KttError('KTT_2003', '当前派单状态不允许该操作', { from: task.status, to: 'assigned' });
    }
    await this.deps.audit?.append({
      actorType: 'staff',
      actorId: command.actorId,
      action: 'admin.dispatch.assign',
      resourceType: 'dispatch_task',
      resourceId: updated.id,
      requestId: command.requestId ?? null,
      ipHash: null,
      beforeData: { status: task.status, merchantId: task.assignedMerchantId, dueAt: task.dueAt },
      afterData: { status: updated.status, merchantId: updated.assignedMerchantId, dueAt: updated.dueAt },
    });
    return updated;
  }

  /** GET /merchant/dispatch-tasks。 */
  listForMerchant(query: DispatchListQuery): Promise<{
    items: DispatchTaskRecord[];
    nextCursor: string | null;
  }> {
    const statuses = query.status ? [query.status] : undefined;
    return this.deps.dispatch.listByMerchant({
      merchantId: query.merchantId,
      ...(statuses ? { statuses } : {}),
      cursor: query.cursor ?? null,
      pageSize: query.pageSize ?? 20,
    });
  }
}
