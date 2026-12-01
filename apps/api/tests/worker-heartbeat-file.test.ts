/**
 * 单元测试：跨进程消费者心跳文件（审查 P2-10）
 *
 * 独立 worker 进程写心跳、API 就绪探针读同一文件；本测试覆盖
 * 写入/读取/新鲜度/停机/缺失/损坏等路径，不依赖数据库与网络。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkerHeartbeat, readWorkerHeartbeatFile } from '@ktt/jobs';

let dir: string;
const NOW = new Date('2026-10-10T00:00:00.000Z');

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'ktt-heartbeat-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('readWorkerHeartbeatFile（P2-10）', () => {
  it('文件缺失 → unknown', () => {
    const snapshot = readWorkerHeartbeatFile(path.join(dir, 'missing.json'), 30_000, NOW);
    expect(snapshot).toEqual({ state: 'unknown', lastTickAt: null, ageMs: null });
  });

  it('文件损坏 → unknown', () => {
    const file = path.join(dir, 'corrupt.json');
    writeFileSync(file, 'not-json');
    expect(readWorkerHeartbeatFile(file, 30_000, NOW).state).toBe('unknown');
  });

  it('消费者写入的 tick 在新鲜窗口内 → ok，跨过窗口 → down', () => {
    const file = path.join(dir, 'fresh.json');
    const heartbeat = new WorkerHeartbeat({ staleMs: 30_000, filePath: file, workerId: 'ktt-test' });
    heartbeat.markStarted();
    heartbeat.markTick(NOW);
    const fresh = readWorkerHeartbeatFile(file, 30_000, NOW);
    expect(fresh.state).toBe('ok');
    expect(fresh.lastTickAt).toBe(NOW.toISOString());
    expect(fresh.ageMs).toBe(0);
    // 同一文件在 31 秒后读取 → down（心跳过期，不得冒充可用）。
    const stale = readWorkerHeartbeatFile(file, 30_000, new Date(NOW.getTime() + 31_000));
    expect(stale.state).toBe('down');
    expect(stale.ageMs).toBe(31_000);
  });

  it('进入停机流程 → 立即 down（即使 tick 很新）', () => {
    const file = path.join(dir, 'stopping.json');
    const heartbeat = new WorkerHeartbeat({ staleMs: 30_000, filePath: file });
    heartbeat.markStarted();
    heartbeat.markTick(NOW);
    heartbeat.markStopping();
    expect(readWorkerHeartbeatFile(file, 30_000, NOW).state).toBe('down');
  });

  it('未落盘（无 filePath）不影响进程内心跳语义', () => {
    const heartbeat = new WorkerHeartbeat({ staleMs: 30_000 });
    expect(heartbeat.read(NOW).state).toBe('unknown');
    heartbeat.markTick(NOW);
    expect(heartbeat.read(NOW).state).toBe('ok');
  });
});
