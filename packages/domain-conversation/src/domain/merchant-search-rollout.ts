/**
 * @ktt/domain-conversation / domain / merchant-search-rollout —— 语义检索灰度放量决策。
 *
 * 依据：任务书 §8 Phase 4「5% → 20% → 50% → 100%，每档至少观察一个完整业务高峰周期，
 * 任一护栏恶化立即关闭开关回旧链路」。
 *
 * 本模块只做**纯决策**：输入当前状态 + 观察窗口指标，输出下一状态。
 * 读文件、查库、写日志都在应用层，便于单测与复用。
 */

/** 放量档位（千分比）：5% → 20% → 50% → 100%。 */
export const ROLLOUT_STAGES = [50, 200, 500, 1000] as const;

export type RolloutAction = 'hold' | 'advance' | 'complete' | 'rollback' | 'latched';

export interface RolloutState {
  /** -1 = 尚未开始（0%）；0..3 对应 ROLLOUT_STAGES。 */
  stageIndex: number;
  /** 进入当前档位的时间（ISO）。 */
  enteredAt: string;
  /** 护栏触发过回滚：latch 住，必须人工解除，避免抖动式反复放量。 */
  latched: boolean;
  reason: string | null;
  lastEvaluatedAt: string | null;
}

export interface RolloutMetrics {
  /** 观察窗口内的影子样本数。 */
  total: number;
  correctedRate: number;
  degradedRate: number;
  unchangedRate: number;
  hardFilterRetainedRate: number;
  /** new_no_match 占比：解析不出任何实体的退化信号。 */
  newNoMatchRate: number;
}

export interface RolloutThresholds {
  /** 进入下一档所需的最小样本数。 */
  minSample: number;
  /**
   * 评估速率型护栏所需的最小样本数。
   * 否则 n=3 时任何比率都会是 0% 或 100%，一次纯属正常的 new_no_match 就会把放量锁死。
   */
  guardrailMinSample: number;
  /** 每档最短观察时长（小时）。 */
  minObservationHours: number;
  /** 解析降级率上限（超过即回滚）。 */
  maxDegradedRate: number;
  /** new_no_match 占比上限（超过即回滚）。 */
  maxNewNoMatchRate: number;
  /** 硬条件保留率下限（低于即回滚）。 */
  minHardFilterRetainedRate: number;
  /** 修正率下限（低于则不放量，但不回滚）。 */
  minCorrectedRate: number;
}

export interface RolloutDecision {
  action: RolloutAction;
  nextState: RolloutState;
  /** 生效的千分比（0 = 关闭新链路）。 */
  permille: number;
  reason: string;
}

export function permilleOf(stageIndex: number): number {
  if (stageIndex < 0) return 0;
  const capped = Math.min(stageIndex, ROLLOUT_STAGES.length - 1);
  return ROLLOUT_STAGES[capped] ?? 0;
}

export function initialRolloutState(now: Date): RolloutState {
  return {
    stageIndex: -1,
    enteredAt: now.toISOString(),
    latched: false,
    reason: null,
    lastEvaluatedAt: null,
  };
}

function hold(state: RolloutState, now: Date, reason: string): RolloutDecision {
  return {
    action: 'hold',
    nextState: { ...state, reason, lastEvaluatedAt: now.toISOString() },
    permille: permilleOf(state.stageIndex),
    reason,
  };
}

/**
 * 决策顺序：已锁定 → 护栏 → 样本量 → 观察时长 → 收益门槛 → 升档/完成。
 * 护栏优先于「样本不足」，因为降级/丢条件即使在少量样本上也是危险信号。
 */
export function evaluateRollout(input: {
  state: RolloutState;
  metrics: RolloutMetrics;
  now: Date;
  thresholds: RolloutThresholds;
}): RolloutDecision {
  const { state, metrics, now, thresholds } = input;

  if (state.latched) {
    return {
      action: 'latched',
      nextState: { ...state, lastEvaluatedAt: now.toISOString() },
      permille: 0,
      reason: state.reason ?? 'guardrail_latched',
    };
  }

  if (metrics.total >= thresholds.guardrailMinSample) {
    if (metrics.degradedRate > thresholds.maxDegradedRate) {
      const reason = 'degraded_rate_exceeded';
      return {
        action: 'rollback',
        nextState: { ...state, latched: true, reason, lastEvaluatedAt: now.toISOString() },
        permille: 0,
        reason,
      };
    }
    if (metrics.newNoMatchRate > thresholds.maxNewNoMatchRate) {
      const reason = 'new_no_match_rate_exceeded';
      return {
        action: 'rollback',
        nextState: { ...state, latched: true, reason, lastEvaluatedAt: now.toISOString() },
        permille: 0,
        reason,
      };
    }
    if (metrics.hardFilterRetainedRate < thresholds.minHardFilterRetainedRate) {
      const reason = 'hard_filter_retention_below_floor';
      return {
        action: 'rollback',
        nextState: { ...state, latched: true, reason, lastEvaluatedAt: now.toISOString() },
        permille: 0,
        reason,
      };
    }
  }

  if (metrics.total < thresholds.minSample) {
    return hold(state, now, 'insufficient_sample');
  }

  const enteredAt = new Date(state.enteredAt).getTime();
  const elapsedHours = (now.getTime() - enteredAt) / (60 * 60 * 1000);
  if (!Number.isFinite(elapsedHours) || elapsedHours < thresholds.minObservationHours) {
    return hold(state, now, 'observation_window_not_met');
  }

  if (metrics.correctedRate < thresholds.minCorrectedRate) {
    return hold(state, now, 'benefit_below_threshold');
  }

  const nextIndex = state.stageIndex + 1;
  if (nextIndex >= ROLLOUT_STAGES.length) {
    return {
      action: 'complete',
      nextState: { ...state, lastEvaluatedAt: now.toISOString() },
      permille: 1000,
      reason: 'all_stages_complete',
    };
  }

  const nextState: RolloutState = {
    stageIndex: nextIndex,
    enteredAt: now.toISOString(),
    latched: false,
    reason: null,
    lastEvaluatedAt: now.toISOString(),
  };
  return {
    action: nextIndex === ROLLOUT_STAGES.length - 1 ? 'complete' : 'advance',
    nextState,
    permille: permilleOf(nextIndex),
    reason: 'advanced',
  };
}
