/**
 * Phase 4 自动放量：状态存储与评估接线（文件状态 + fail-closed + 分桶解析）。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Env } from '@ktt/config';
import {
  createFileRolloutStore,
  createPermilleResolver,
  evaluateAndAdvance,
  thresholdsFromEnv,
} from '../src/services/merchant-search-rollout.ts';

const dir = mkdtempSync(join(tmpdir(), 'ktt-rollout-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NOW = new Date('2026-11-24T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

function envOf(overrides: Record<string, unknown> = {}): Env {
  return {
    MERCHANT_SEARCH_ROLLOUT_WINDOW_HOURS: 24,
    MERCHANT_SEARCH_ROLLOUT_MIN_SAMPLE: 100,
    MERCHANT_SEARCH_ROLLOUT_MIN_OBSERVATION_HOURS: 24,
    MERCHANT_SEARCH_ROLLOUT_MAX_DEGRADED_PCT: 2,
    MERCHANT_SEARCH_ROLLOUT_MAX_NEW_NO_MATCH_PCT: 10,
    MERCHANT_SEARCH_ROLLOUT_MIN_HARD_FILTER_PCT: 90,
    MERCHANT_SEARCH_ROLLOUT_MIN_CORRECTED_PCT: 5,
    ...overrides,
  } as unknown as Env;
}

describe('状态文件', () => {
  it('不存在时按 0% 起步', () => {
    const store = createFileRolloutStore(join(dir, 'missing.json'));
    const state = store.read(NOW);
    expect(state.stageIndex).toBe(-1);
    expect(state.latched).toBe(false);
  });

  it('写入后可读回同样状态', () => {
    const file = join(dir, 'roundtrip.json');
    const store = createFileRolloutStore(file);
    store.write({
      stageIndex: 1,
      enteredAt: NOW.toISOString(),
      latched: false,
      reason: 'advanced',
      lastEvaluatedAt: NOW.toISOString(),
    });
    const state = store.read(NOW);
    expect(state.stageIndex).toBe(1);
    expect(state.reason).toBe('advanced');
  });

  it('文件损坏 → fail-closed 回 0% 并标注原因', () => {
    const file = join(dir, 'broken.json');
    writeFileSync(file, '{not-json', 'utf8');
    const state = createFileRolloutStore(file).read(NOW);
    expect(state.stageIndex).toBe(-1);
    expect(state.reason).toBe('state_unreadable');
  });
});

describe('分桶解析器', () => {
  it('按档位返回千分比，latch 后强制 0', () => {
    const file = join(dir, 'permille.json');
    const store = createFileRolloutStore(file);
    let clock = NOW.getTime();
    const resolve = createPermilleResolver(store, () => new Date(clock), 0);

    store.write({ stageIndex: 1, enteredAt: NOW.toISOString(), latched: false, reason: null, lastEvaluatedAt: null });
    expect(resolve()).toBe(200);

    store.write({ stageIndex: 3, enteredAt: NOW.toISOString(), latched: true, reason: 'degraded', lastEvaluatedAt: null });
    clock += 1000;
    expect(resolve()).toBe(0);
  });

  it('TTL 内复用缓存，不重复读盘', () => {
    const store = {
      readCalls: 0,
      read() {
        this.readCalls += 1;
        return { stageIndex: 0, enteredAt: NOW.toISOString(), latched: false, reason: null, lastEvaluatedAt: null };
      },
      write() {},
    };
    let clock = NOW.getTime();
    const resolve = createPermilleResolver(store, () => new Date(clock), 10_000);
    expect(resolve()).toBe(50);
    expect(resolve()).toBe(50);
    expect(store.readCalls).toBe(1);
    clock += 20_000;
    resolve();
    expect(store.readCalls).toBe(2);
  });
});

describe('评估推进', () => {
  it('健康指标 + 达标时长 → 升到 5% 并写回状态', async () => {
    const file = join(dir, 'advance.json');
    const store = createFileRolloutStore(file);
    store.write({
      stageIndex: -1,
      enteredAt: new Date(NOW.getTime() - 25 * HOUR).toISOString(),
      latched: false,
      reason: null,
      lastEvaluatedAt: null,
    });

    const result = await evaluateAndAdvance({
      summarize: async () => ({
        total: 500,
        newNoMatchWithQuery: 25,
        correctedRate: 0.45,
        degradedRate: 0,
        unchangedRate: 0.4,
        hardFilterRetainedRate: 0.97,
        byDiffKind: [
          { key: 'name_to_category', count: 200 },
          { key: 'new_no_match', count: 25 },
        ],
      }),
      store,
      env: envOf(),
      now: NOW,
    });

    expect(result.decision.action).toBe('advance');
    expect(result.decision.permille).toBe(50);
    expect(result.metrics.newNoMatchRate).toBeCloseTo(0.05, 4);
    expect(store.read(NOW).stageIndex).toBe(0);
    expect(result.window.to).toBe('2026-11-24');
  });

  it('降级率超限 → 回滚并 latch，状态文件持久化', async () => {
    const file = join(dir, 'rollback.json');
    const store = createFileRolloutStore(file);
    store.write({
      stageIndex: 2,
      enteredAt: new Date(NOW.getTime() - 30 * HOUR).toISOString(),
      latched: false,
      reason: null,
      lastEvaluatedAt: null,
    });

    const result = await evaluateAndAdvance({
      summarize: async () => ({
        total: 400,
        newNoMatchWithQuery: 0,
        correctedRate: 0.5,
        degradedRate: 0.08,
        unchangedRate: 0.3,
        hardFilterRetainedRate: 0.95,
        byDiffKind: [],
      }),
      store,
      env: envOf(),
      now: NOW,
    });

    expect(result.decision.action).toBe('rollback');
    expect(result.decision.permille).toBe(0);
    const persisted = store.read(NOW);
    expect(persisted.latched).toBe(true);
    expect(persisted.reason).toBe('degraded_rate_exceeded');
  });

  it('阈值换算正确（百分比 → 比率）', () => {
    expect(thresholdsFromEnv(envOf()).maxDegradedRate).toBeCloseTo(0.02, 4);
    expect(thresholdsFromEnv(envOf()).minHardFilterRetainedRate).toBeCloseTo(0.9, 4);
  });
});
