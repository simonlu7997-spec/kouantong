/**
 * 周期调度装配单测（2026-11-09）：确保记忆阶段 3 开关打开时
 * `memory.summary.scan` 真正进入周期调度表（此前缺失导致摘要恒为 0 行），
 * 关闭时完全不调度（等价阶段 1 行为）。
 */
import { describe, expect, it } from 'vitest';
import type { Env } from '@ktt/config';
import {
  CONVERSATION_MEMORY_SUMMARY_JOB_TYPE,
  MEMORY_RETENTION_JOB_TYPE,
  MEMORY_SUMMARY_SCAN_JOB_TYPE,
} from '@ktt/jobs';
import { buildWorkerSchedules } from '../src/bootstrap/job-handlers.ts';

function makeEnv(overrides: Partial<Env>): Env {
  return {
    AUDIO_CLEANUP_INTERVAL_MINUTES: 60,
    MEMORY_SUMMARY_STAGE3_ENABLED: true,
    MEMORY_SUMMARY_INTERVAL_MINUTES: 15,
    MEMORY_RETENTION_INTERVAL_MINUTES: 1440,
    ...overrides,
  } as unknown as Env;
}

describe('buildWorkerSchedules / 记忆阶段 3', () => {
  it('开关打开时调度扫描与过期清理，扫描间隔取自 MEMORY_SUMMARY_INTERVAL_MINUTES', () => {
    const schedules = buildWorkerSchedules(makeEnv({}), { audioCleanupJobType: 'audio-cleanup' });
    const byType = new Map(schedules.map((entry) => [entry.jobType, entry]));

    const scan = byType.get(MEMORY_SUMMARY_SCAN_JOB_TYPE);
    expect(scan).toBeDefined();
    expect(scan!.everyMs).toBe(15 * 60 * 1000);
    expect(scan!.dedupeKey).toBe('memory-summary-scan');

    const retention = byType.get(MEMORY_RETENTION_JOB_TYPE);
    expect(retention).toBeDefined();
    expect(retention!.everyMs).toBe(1440 * 60 * 1000);
  });

  it('扫描间隔跟随配置变化，不等同于过期清理间隔', () => {
    const schedules = buildWorkerSchedules(
      makeEnv({ MEMORY_SUMMARY_INTERVAL_MINUTES: 5, MEMORY_RETENTION_INTERVAL_MINUTES: 60 }),
      { audioCleanupJobType: 'audio-cleanup' },
    );
    const scan = schedules.find((entry) => entry.jobType === MEMORY_SUMMARY_SCAN_JOB_TYPE);
    const retention = schedules.find((entry) => entry.jobType === MEMORY_RETENTION_JOB_TYPE);

    expect(scan!.everyMs).toBe(5 * 60 * 1000);
    expect(retention!.everyMs).toBe(60 * 60 * 1000);
  });

  it('开关关闭时既不调度扫描也不调度过期清理（等价阶段 1）', () => {
    const schedules = buildWorkerSchedules(makeEnv({ MEMORY_SUMMARY_STAGE3_ENABLED: false }), {
      audioCleanupJobType: 'audio-cleanup',
    });
    const types = schedules.map((entry) => entry.jobType);

    expect(types).not.toContain(MEMORY_SUMMARY_SCAN_JOB_TYPE);
    expect(types).not.toContain(MEMORY_RETENTION_JOB_TYPE);
    expect(types).not.toContain(CONVERSATION_MEMORY_SUMMARY_JOB_TYPE);
  });

  it('基础任务始终存在，不受记忆开关影响', () => {
    const schedules = buildWorkerSchedules(makeEnv({ MEMORY_SUMMARY_STAGE3_ENABLED: false }), {
      audioCleanupJobType: 'audio-cleanup',
    });
    expect(schedules.some((entry) => entry.jobType === 'audio-cleanup')).toBe(true);
    expect(schedules.length).toBeGreaterThanOrEqual(4);
  });
});
