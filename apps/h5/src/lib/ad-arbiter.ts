/**
 * @ktt/h5 / lib / ad-arbiter —— 一视口最多一条广告（ARCH_SPEC_redesign_v2 §7.8）
 *
 * 规则：
 *  - 同一时刻只允许一条广告处于「可见」状态；
 *  - 第二条即使进入视口也保持隐藏，直到第一条离开视口并持续 300ms；
 *  - 第一条在 300ms 内回到视口则取消释放，第二条继续隐藏（避免抖动）；
 *  - 组件卸载等价于离开视口（走同一 300ms 宽限）。
 *
 * 不涉及任何业务数据，纯展示仲裁；隐藏用 visibility（保留布局盒子），
 * 这样 IntersectionObserver 仍能持续观测到它的几何位置，不会出现「隐藏后再也无法恢复」。
 */

const LEAVE_GRACE_MS = 300;

export interface AdSlotHandle {
  /** 视口相交状态变化（由 IntersectionObserver 回调驱动）。 */
  setIntersecting(value: boolean): void;
  /** 卸载：不再参与仲裁。 */
  dispose(): void;
}

interface SlotEntry {
  notify: (visible: boolean) => void;
}

const slots = new Map<string, SlotEntry>();
const intersecting = new Map<string, SlotEntry>();
let activeId: string | null = null;
let leaveTimer: ReturnType<typeof setTimeout> | null = null;

function notify(id: string, visible: boolean): void {
  slots.get(id)?.notify(visible);
}

function cancelLeaveTimer(): void {
  if (leaveTimer !== null) {
    clearTimeout(leaveTimer);
    leaveTimer = null;
  }
}

function activate(id: string): void {
  if (activeId === id) {
    notify(id, true);
    return;
  }
  const previous = activeId;
  activeId = id;
  if (previous !== null) notify(previous, false);
  notify(id, true);
}

function nextCandidate(exclude: string | null): string | null {
  for (const id of intersecting.keys()) {
    if (id !== exclude) return id;
  }
  return null;
}

function releaseAndPromote(leavingId: string): void {
  if (activeId !== leavingId) return;
  activeId = null;
  const next = nextCandidate(leavingId);
  if (next !== null) activate(next);
}

/** 为一条广告注册仲裁槽位；返回句柄供组件驱动相交状态。 */
export function registerAdSlot(id: string, notifyVisible: (visible: boolean) => void): AdSlotHandle {
  // 同一 campaign 重新挂载时先清掉旧槽位，避免 activeId 指向已卸载实例。
  const existing = slots.get(id);
  if (existing) existing.notify = notifyVisible;
  else slots.set(id, { notify: notifyVisible });

  return {
    setIntersecting(value: boolean): void {
      if (value) {
        intersecting.set(id, slots.get(id) ?? { notify: notifyVisible });
        if (activeId === id) {
          cancelLeaveTimer();
          notify(id, true);
          return;
        }
        if (activeId === null) {
          activate(id);
          return;
        }
        // 已有其它广告可见：本条保持隐藏（不抢占）。
        notify(id, false);
        return;
      }

      intersecting.delete(id);
      if (activeId !== id) return;
      cancelLeaveTimer();
      leaveTimer = setTimeout(() => {
        leaveTimer = null;
        if (intersecting.has(id)) return;
        releaseAndPromote(id);
      }, LEAVE_GRACE_MS);
    },

    dispose(): void {
      slots.delete(id);
      intersecting.delete(id);
      if (activeId === id) {
        cancelLeaveTimer();
        releaseAndPromote(id);
      }
    },
  };
}

/** 测试用：重置仲裁器内部状态。 */
export function resetAdArbiter(): void {
  cancelLeaveTimer();
  activeId = null;
  slots.clear();
  intersecting.clear();
}
