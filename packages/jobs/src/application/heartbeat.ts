/**
 * @ktt/jobs / application / heartbeat —— 后台任务消费者心跳（ARCH_SPEC §7.6 就绪探针数据源）。
 *
 * 就绪探针必须反映真实运行状态：只有“最近一次成功 tick”仍在新鲜窗口内才视为 ok。
 * 从未 tick（unknown）与心跳过期/已停止（down）都不得冒充可用。
 *
 * 跨进程（审查 P2-10）：消费者可作为独立进程运行（apps/api/src/worker.ts），
 * API 进程不再内嵌消费者。此时用 WORKER_HEARTBEAT_FILE 作为跨进程心跳载体：
 * worker 进程在每次状态变化时落盘，API 的就绪探针读取同一文件。
 */
import { readFileSync, writeFileSync } from 'node:fs';

export type WorkerHealthState = 'ok' | 'down' | 'unknown';

export interface WorkerHealthSnapshot {
  state: WorkerHealthState;
  /** 最近一次成功 tick 的 ISO 时间戳；从未 tick 为 null。 */
  lastTickAt: string | null;
  /** 距最近一次成功 tick 的毫秒数；从未 tick 为 null。 */
  ageMs: number | null;
}

export interface WorkerHeartbeatOptions {
  /** 心跳新鲜窗口（毫秒）；超过即视为不可用。 */
  staleMs: number;
  /** 可选：把心跳落盘到该文件，供另一进程的就绪探针读取。 */
  filePath?: string;
  /** 写入文件的消费者标识（默认 'worker'）。 */
  workerId?: string;
}

/** 落盘的心跳快照（跨进程读取用）。 */
export interface WorkerHeartbeatFileSnapshot {
  workerId: string;
  pid: number;
  lastTickAt: string | null;
  stopping: boolean;
  updatedAt: string;
}

export class WorkerHeartbeat {
  readonly staleMs: number;
  readonly filePath: string | null;
  readonly workerId: string;
  private lastTickAt: Date | null = null;
  private stopping = false;

  constructor(options: WorkerHeartbeatOptions) {
    this.staleMs = options.staleMs;
    this.filePath = options.filePath ?? null;
    this.workerId = options.workerId ?? 'worker';
  }

  /** 记录一次成功 tick（每轮领取/执行结束调用一次）。 */
  markTick(at: Date = new Date()): void {
    this.lastTickAt = at;
    this.persist();
  }

  /** 消费者开始运行：清除停止标记。 */
  markStarted(): void {
    this.stopping = false;
    this.persist();
  }

  /** 进程进入关闭流程：立即报告不可用，避免停机期间探针仍显示 ready。 */
  markStopping(): void {
    this.stopping = true;
    this.persist();
  }

  read(now: Date = new Date()): WorkerHealthSnapshot {
    if (this.stopping) {
      const last = this.lastTickAt;
      return {
        state: 'down',
        lastTickAt: last ? last.toISOString() : null,
        ageMs: last ? now.getTime() - last.getTime() : null,
      };
    }
    if (!this.lastTickAt) {
      return { state: 'unknown', lastTickAt: null, ageMs: null };
    }
    const ageMs = now.getTime() - this.lastTickAt.getTime();
    return {
      state: ageMs <= this.staleMs ? 'ok' : 'down',
      lastTickAt: this.lastTickAt.toISOString(),
      ageMs,
    };
  }

  /** 心跳落盘（best-effort：心跳写入失败绝不能影响消费者运行）。 */
  private persist(): void {
    if (!this.filePath) return;
    const snapshot: WorkerHeartbeatFileSnapshot = {
      workerId: this.workerId,
      pid: process.pid,
      lastTickAt: this.lastTickAt ? this.lastTickAt.toISOString() : null,
      stopping: this.stopping,
      updatedAt: new Date().toISOString(),
    };
    try {
      writeFileSync(this.filePath, JSON.stringify(snapshot) + '\n', { encoding: 'utf8', mode: 0o600 });
    } catch {
      // 忽略：心跳文件不可写不应中断消费。
    }
  }
}

const UNKNOWN: WorkerHealthSnapshot = { state: 'unknown', lastTickAt: null, ageMs: null };

function parseSnapshot(raw: string): WorkerHeartbeatFileSnapshot | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    const lastTickAt = record.lastTickAt;
    if (lastTickAt !== null && typeof lastTickAt !== 'string') return null;
    return {
      workerId: typeof record.workerId === 'string' ? record.workerId : 'worker',
      pid: typeof record.pid === 'number' ? record.pid : 0,
      lastTickAt: lastTickAt,
      stopping: record.stopping === true,
      updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
    };
  } catch {
    return null;
  }
}

/**
 * 读取跨进程心跳文件并判定健康状态（供独立 worker + API 就绪探针共用）。
 * 文件缺失/损坏 → unknown；stopping=true → down；否则按 staleMs 判定。
 */
export function readWorkerHeartbeatFile(
  filePath: string,
  staleMs: number,
  now: Date = new Date(),
): WorkerHealthSnapshot {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch {
    return UNKNOWN;
  }
  const snapshot = parseSnapshot(raw);
  if (!snapshot || snapshot.lastTickAt === null) return UNKNOWN;
  const lastTickAt = new Date(snapshot.lastTickAt);
  const ageMs = now.getTime() - lastTickAt.getTime();
  if (snapshot.stopping) return { state: 'down', lastTickAt: snapshot.lastTickAt, ageMs };
  return { state: ageMs <= staleMs ? 'ok' : 'down', lastTickAt: snapshot.lastTickAt, ageMs };
}

/** 构造供 Fastify 就绪探针使用的读取函数（独立 worker 部署形态）。 */
export function createWorkerHealthReader(options: {
  filePath: string;
  staleMs: number;
}): () => WorkerHealthSnapshot {
  return () => readWorkerHeartbeatFile(options.filePath, options.staleMs);
}
