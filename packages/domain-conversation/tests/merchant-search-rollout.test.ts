/**
 * Phase 4 自动放量：决策引擎单测。
 *
 * 覆盖升档（5%→20%→50%→100%）、样本/时长门槛、三条例护栏、latch 后不再自动恢复。
 */
import { describe, expect, it } from 'vitest';
import {
  evaluateRollout,
  initialRolloutState,
  permilleOf,
  ROLLOUT_STAGES,
  type RolloutMetrics,
  type RolloutState,
  type RolloutThresholds,
} from '../src/domain/merchant-search-rollout.ts';

const NOW = new Date('2026-11-24T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

const thresholds: RolloutThresholds = {
  minSample: 100,
  guardrailMinSample: 10,
  minObservationHours: 24,
  maxDegradedRate: 0.02,
  maxNewNoMatchRate: 0.1,
  minHardFilterRetainedRate: 0.9,
  minCorrectedRate: 0.05,
};

const healthy: RolloutMetrics = {
  total: 200,
  correctedRate: 0.5,
  degradedRate: 0,
  unchangedRate: 0.3,
  hardFilterRetainedRate: 0.95,
  newNoMatchRate: 0.05,
};

function stateAt(stageIndex: number, hoursAgo: number, latched = false): RolloutState {
  return {
    stageIndex,
    enteredAt: new Date(NOW.getTime() - hoursAgo * HOUR).toISOString(),
    latched,
    reason: null,
    lastEvaluatedAt: null,
  };
}

describe('放量档位映射', () => {
  it('未开始时为 0%，档位依次 5/20/50/100%', () => {
    expect(permilleOf(-1)).toBe(0);
    expect(ROLLOUT_STAGES).toEqual([50, 200, 500, 1000]);
    expect(permilleOf(0)).toBe(50);
    expect(permilleOf(3)).toBe(1000);
    expect(permilleOf(9)).toBe(1000);
  });

  it('初始状态为 0%', () => {
    expect(initialRolloutState(NOW).stageIndex).toBe(-1);
    expect(permilleOf(initialRolloutState(NOW).stageIndex)).toBe(0);
  });
});

describe('升档', () => {
  it('样本、时长、收益都达标 → 5%', () => {
    const decision = evaluateRollout({ state: stateAt(-1, 25), metrics: healthy, now: NOW, thresholds });
    expect(decision.action).toBe('advance');
    expect(decision.permille).toBe(50);
    expect(decision.nextState.stageIndex).toBe(0);
    expect(decision.nextState.enteredAt).toBe(NOW.toISOString());
  });

  it('最后一档再达标 → complete 且 100%', () => {
    const decision = evaluateRollout({ state: stateAt(2, 25), metrics: healthy, now: NOW, thresholds });
    expect(decision.action).toBe('complete');
    expect(decision.permille).toBe(1000);
    expect(decision.nextState.stageIndex).toBe(3);
  });

  it('已在 100% → complete，不越界', () => {
    const decision = evaluateRollout({ state: stateAt(3, 25), metrics: healthy, now: NOW, thresholds });
    expect(decision.action).toBe('complete');
    expect(decision.permille).toBe(1000);
  });
});

describe('门槛与护栏', () => {
  it('样本不足 → hold，保持当前档位', () => {
    const decision = evaluateRollout({
      state: stateAt(0, 25),
      metrics: { ...healthy, total: 10 },
      now: NOW,
      thresholds,
    });
    expect(decision.action).toBe('hold');
    expect(decision.reason).toBe('insufficient_sample');
    expect(decision.permille).toBe(50);
  });

  it('观察时长不足 → hold', () => {
    const decision = evaluateRollout({ state: stateAt(0, 1), metrics: healthy, now: NOW, thresholds });
    expect(decision.action).toBe('hold');
    expect(decision.reason).toBe('observation_window_not_met');
  });

  it('修正率低于门槛 → hold（不升档也不回滚）', () => {
    const decision = evaluateRollout({
      state: stateAt(0, 25),
      metrics: { ...healthy, correctedRate: 0.01 },
      now: NOW,
      thresholds,
    });
    expect(decision.action).toBe('hold');
    expect(decision.reason).toBe('benefit_below_threshold');
  });

  it('解析降级超限 → rollback 并 latch 到 0%', () => {
    const decision = evaluateRollout({
      state: stateAt(1, 25),
      metrics: { ...healthy, degradedRate: 0.05 },
      now: NOW,
      thresholds,
    });
    expect(decision.action).toBe('rollback');
    expect(decision.permille).toBe(0);
    expect(decision.nextState.latched).toBe(true);
    expect(decision.nextState.reason).toBe('degraded_rate_exceeded');
  });

  it('new_no_match 超限 → rollback', () => {
    const decision = evaluateRollout({
      state: stateAt(1, 25),
      metrics: { ...healthy, newNoMatchRate: 0.2 },
      now: NOW,
      thresholds,
    });
    expect(decision.action).toBe('rollback');
    expect(decision.nextState.reason).toBe('new_no_match_rate_exceeded');
  });

  it('硬条件保留率低于下限 → rollback', () => {
    const decision = evaluateRollout({
      state: stateAt(1, 25),
      metrics: { ...healthy, hardFilterRetainedRate: 0.5 },
      now: NOW,
      thresholds,
    });
    expect(decision.action).toBe('rollback');
    expect(decision.nextState.reason).toBe('hard_filter_retention_below_floor');
  });

  it('已 latch → 保持 0%，不会因指标恢复自动放量', () => {
    const decision = evaluateRollout({ state: stateAt(2, 30, true), metrics: healthy, now: NOW, thresholds });
    expect(decision.action).toBe('latched');
    expect(decision.permille).toBe(0);
    expect(decision.nextState.latched).toBe(true);
  });

  it('护栏判断优先于升档所需样本量（达到护栏样本下限即回滚）', () => {
    const decision = evaluateRollout({
      state: stateAt(0, 25),
      metrics: { ...healthy, total: 20, degradedRate: 0.5 },
      now: NOW,
      thresholds,
    });
    expect(decision.action).toBe('rollback');
  });

  it('样本量低于护栏下限时不做速率判定（避免 n=3 的 100% 误伤）', () => {
    const decision = evaluateRollout({
      state: stateAt(0, 25),
      metrics: { ...healthy, total: 5, degradedRate: 1, newNoMatchRate: 1 },
      now: NOW,
      thresholds,
    });
    expect(decision.action).toBe('hold');
    expect(decision.reason).toBe('insufficient_sample');
  });
});
