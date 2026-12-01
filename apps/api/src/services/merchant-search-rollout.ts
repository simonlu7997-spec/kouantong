/**
 * @ktt/api / services / merchant-search-rollout —— 语义检索自动放量的状态与评估。
 *
 * 职责分工：
 *  - 决策纯函数在 @ktt/domain-conversation（merchant-search-rollout.ts），可单测；
 *  - 本文件负责读状态文件、查 shadow 聚合、写回状态，并给编排层提供 permille 解析器。
 *
 * 安全取向：
 *  - 状态文件读不出来 → fail-closed 回 0%（旧链路）；
 *  - 护栏触发 → latch 回滚，必须人工删除/修正状态文件才重新放量；
 *  - 任何写文件失败都不影响主流程。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Env } from '@ktt/config';
import {
  evaluateRollout,
  initialRolloutState,
  permilleOf,
  type RolloutDecision,
  type RolloutMetrics,
  type RolloutState,
  type RolloutThresholds,
} from '@ktt/domain-conversation';

export const MERCHANT_SEARCH_ROLLOUT_JOB_TYPE = 'merchant-search-rollout';

export interface RolloutStore {
  read(now: Date): RolloutState;
  write(state: RolloutState): void;
}

export function createFileRolloutStore(filePath: string): RolloutStore {
  return {
    read(now: Date): RolloutState {
      try {
        if (!existsSync(filePath)) return initialRolloutState(now);
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<RolloutState>;
        return {
          stageIndex: typeof parsed.stageIndex === 'number' ? parsed.stageIndex : -1,
          enteredAt: typeof parsed.enteredAt === 'string' ? parsed.enteredAt : now.toISOString(),
          latched: parsed.latched === true,
          reason: typeof parsed.reason === 'string' ? parsed.reason : null,
          lastEvaluatedAt: typeof parsed.lastEvaluatedAt === 'string' ? parsed.lastEvaluatedAt : null,
        };
      } catch {
        // fail-closed：状态文件损坏时回到 0%，绝不放量。
        return {
          stageIndex: -1,
          enteredAt: now.toISOString(),
          latched: false,
          reason: 'state_unreadable',
          lastEvaluatedAt: null,
        };
      }
    },
    write(state: RolloutState): void {
      try {
        mkdirSync(dirname(filePath), { recursive: true });
        writeFileSync(filePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
      } catch {
        // 写失败只影响下次评估的结果精度，不影响用户请求。
      }
    },
  };
}

/** 每 15 秒最多读一次状态文件，避免每轮对话都碰磁盘。 */
export function createPermilleResolver(
  store: RolloutStore,
  now: () => Date = () => new Date(),
  ttlMs = 15_000,
): () => number {
  let cachedAt = 0;
  let cachedPermille = 0;
  return () => {
    const nowMs = now().getTime();
    if (nowMs - cachedAt < ttlMs) return cachedPermille;
    const state = store.read(now());
    cachedPermille = state.latched ? 0 : permilleOf(state.stageIndex);
    cachedAt = nowMs;
    return cachedPermille;
  };
}

export function thresholdsFromEnv(env: Env): RolloutThresholds {
  const minSample = env.MERCHANT_SEARCH_ROLLOUT_MIN_SAMPLE;
  return {
    minSample,
    // 护栏至少要有 1/10 的最小样本量，且不少于 10 条，避免小样本比率误伤。
    guardrailMinSample: Math.max(10, Math.floor(minSample / 10)),
    minObservationHours: env.MERCHANT_SEARCH_ROLLOUT_MIN_OBSERVATION_HOURS,
    maxDegradedRate: env.MERCHANT_SEARCH_ROLLOUT_MAX_DEGRADED_PCT / 100,
    maxNewNoMatchRate: env.MERCHANT_SEARCH_ROLLOUT_MAX_NEW_NO_MATCH_PCT / 100,
    minHardFilterRetainedRate: env.MERCHANT_SEARCH_ROLLOUT_MIN_HARD_FILTER_PCT / 100,
    minCorrectedRate: env.MERCHANT_SEARCH_ROLLOUT_MIN_CORRECTED_PCT / 100,
  };
}

export interface ShadowSummaryLike {
  total: number;
  /**
   * 用户确实给了实体短语（legacy 当店名）但新解析完全无命中的条数。
   * 纯浏览（没给 term）的 new_no_match 属正常，不计入降级。
   */
  newNoMatchWithQuery: number;
  correctedRate: number;
  degradedRate: number;
  unchangedRate: number;
  hardFilterRetainedRate: number;
  byDiffKind: Array<{ key: string; count: number }>;
}

export interface RolloutEvaluation {
  decision: RolloutDecision;
  metrics: RolloutMetrics;
  window: { from: string; to: string };
}

export async function evaluateAndAdvance(input: {
  summarize: (from: string, to: string) => Promise<ShadowSummaryLike>;
  store: RolloutStore;
  env: Env;
  now: Date;
}): Promise<RolloutEvaluation> {
  const windowHours = input.env.MERCHANT_SEARCH_ROLLOUT_WINDOW_HOURS;
  const fromDate = new Date(input.now.getTime() - windowHours * 60 * 60 * 1000);
  const from = fromDate.toISOString().slice(0, 10);
  const to = input.now.toISOString().slice(0, 10);

  const summary = await input.summarize(from, to);
  const newNoMatch = summary.newNoMatchWithQuery;
  const metrics: RolloutMetrics = {
    total: summary.total,
    correctedRate: summary.correctedRate,
    degradedRate: summary.degradedRate,
    unchangedRate: summary.unchangedRate,
    hardFilterRetainedRate: summary.hardFilterRetainedRate,
    newNoMatchRate: summary.total === 0 ? 0 : Number((newNoMatch / summary.total).toFixed(4)),
  };

  const decision = evaluateRollout({
    state: input.store.read(input.now),
    metrics,
    now: input.now,
    thresholds: thresholdsFromEnv(input.env),
  });
  input.store.write(decision.nextState);
  return { decision, metrics, window: { from, to } };
}
