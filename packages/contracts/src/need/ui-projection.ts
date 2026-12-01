/**
 * @ktt/contracts / need / ui-projection —— 领域状态 → UI 阶段（纯映射）。
 *
 * 约束（实施任务书 §9）：
 *  - 只是**展示投影**，不是数据库状态机，也不得反向驱动领域状态；
 *  - `expired` 是一等状态，绝不归入 `failed`（超时 ≠ 失败）；
 *  - 每个领域分别映射，错误文案由调用方按领域生成。
 */

export type UiTaskPhase =
  | 'draft'
  | 'needs_confirmation'
  | 'in_progress'
  | 'needs_user_action'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'expired';

export type TaskDomain = 'hotel' | 'shopping' | 'ride';

/** 住宿订单状态映射（hotel_order_status 枚举）。 */
export function projectHotelOrderPhase(status: string): UiTaskPhase {
  switch (status) {
    case 'pending_inventory':
      return 'in_progress';
    case 'pending_payment':
      return 'needs_user_action';
    case 'paid':
    case 'merchant_confirmed':
    case 'checked_in':
      return 'in_progress';
    case 'completed':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    case 'refund_pending':
      return 'in_progress';
    case 'refunded':
      return 'completed';
    case 'expired':
      return 'expired';
    default:
      return 'in_progress';
  }
}

/** 代搜订单状态映射（shopping_order_status 枚举）。 */
export function projectShoppingOrderPhase(status: string): UiTaskPhase {
  switch (status) {
    case 'pending_quote':
    case 'pending_payment':
      return 'needs_user_action';
    case 'paid':
    case 'merchant_ordering':
    case 'shipped_to_merchant':
    case 'received_by_merchant':
    case 'refund_pending':
      return 'in_progress';
    case 'ready_for_pickup':
      return 'needs_user_action';
    case 'delivered':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    case 'refunded':
      return 'completed';
    case 'expired':
      return 'expired';
    default:
      return 'in_progress';
  }
}

/** 叫车单状态映射（open → contacted → closed，另有 cancelled/expired）。 */
export function projectRidePhase(status: string): UiTaskPhase {
  switch (status) {
    case 'open':
      return 'in_progress';
    case 'contacted':
      return 'needs_user_action';
    case 'closed':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    case 'expired':
      return 'expired';
    default:
      return 'in_progress';
  }
}

/** 统一入口：按领域选择映射。 */
export function projectTaskPhase(domain: TaskDomain, status: string): UiTaskPhase {
  if (domain === 'hotel') return projectHotelOrderPhase(status);
  if (domain === 'shopping') return projectShoppingOrderPhase(status);
  return projectRidePhase(status);
}

/**
 * 领域错误文案（按域定制，避免「叫车超时」被写成「下单失败」）。
 * 三语由调用方按 locale 取用；此处只给 zh-CN 基准。
 */
export function expiredCopyZh(domain: TaskDomain): string {
  if (domain === 'hotel') return '房态保留已超时，请重新查询房态';
  if (domain === 'shopping') return '候选报价已失效，请重新搜索';
  return '12 分钟内暂无司机联系，可重新发布';
}
