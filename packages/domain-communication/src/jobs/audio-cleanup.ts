/**
 * @ktt/domain-communication / jobs / audio-cleanup —— 音频 24h 清理（Task 19 / §2.4）。
 *
 * 走 @ktt/jobs 的 job_queue：handler 幂等，扫描过期资产并删除（标记 deletedAt）。
 * 判定以 expiresAt ≤ now 为准，重复执行不会重复删除。
 *
 * ⚠️ 任务按**音频存储实例**隔离（审查 P1-6 延伸）：清理效果是进程本地的（各自指向自己的
 * 存储根），而 job_queue 是全局共享的。若所有消费者共用同一个 job_type，别的消费者会把
 * 任务领走、在它自己的存储根上「成功」但什么都没删 —— 属主的过期音频（含个人语音）就永远
 * 不会被清理。因此 job_type 带上存储实例作用域指纹，只有属主消费者领取。
 */
import { createHash } from 'node:crypto';
import type { AudioAssetRecord, AudioAssetStorePort, ClockPort, JobEnqueuePort } from '../ports/index.ts';

/** 清理任务的基础类型（统计/前缀过滤与文档用；实际注册与入队见 audioCleanupJobType）。 */
export const AUDIO_CLEANUP_JOB_TYPE = 'communication.audio.cleanup';

/** 作用域指纹长度（十六进制字符数）。 */
const SCOPE_DIGEST_LENGTH = 16;

/**
 * 按存储实例作用域派生清理任务的 job_type：`<基础类型>.<指纹>`。
 * 作用域通常是音频存储根目录；同一 job_queue 上其他存储实例的消费者不会领取本任务。
 */
export function audioCleanupJobType(scope: string): string {
  const digest = createHash('sha256').update(scope).digest('hex').slice(0, SCOPE_DIGEST_LENGTH);
  return AUDIO_CLEANUP_JOB_TYPE + '.' + digest;
}

export interface AudioCleanupDeps {
  assets: AudioAssetStorePort;
  clock: ClockPort;
  /** 音频存储实例作用域（存储根目录），决定本 handler 在共享队列上注册/入队的 job_type。 */
  scope: string;
  /** 清理间隔（分钟）；默认 60。 */
  intervalMinutes?: number;
}

export interface AudioCleanupSummary {
  scanned: number;
  deleted: number;
  /** 直接扫描存储目录回收的孤儿/残留文件数（审查 P1-6）。 */
  orphansRemoved: number;
}

export interface AudioCleanupHandler {
  (payload: unknown): Promise<void>;
  /** 该 handler 在共享 job_queue 上注册/入队使用的 job_type（按存储实例隔离）。 */
  readonly jobType: string;
  /** 测试与离线校验用：直接运行并返回统计。 */
  run(): Promise<AudioCleanupSummary>;
}

export function createAudioCleanupHandler(deps: AudioCleanupDeps): AudioCleanupHandler {
  const jobType = audioCleanupJobType(deps.scope);
  const run = async (): Promise<AudioCleanupSummary> => {
    const now = deps.clock.now();
    // 索引损坏/不可用时 listExpired 会显式抛错（审查 P1-6）：宁可失败告警，也不按空库误判。
    const expired: AudioAssetRecord[] = await deps.assets.listExpired({ now });
    let deleted = 0;
    for (const asset of expired) {
      if (asset.deletedAt !== null) continue;
      await deps.assets.markDeleted(asset.id, now);
      deleted += 1;
    }
    // 直接扫描 data/ 回收孤儿文件（put 半途失败残留、删除中途崩溃残留）。
    const orphansRemoved = deps.assets.sweepOrphans ? await deps.assets.sweepOrphans(now) : 0;
    return { scanned: expired.length, deleted, orphansRemoved };
  };
  const handler = async (): Promise<void> => {
    await run();
  };
  return Object.assign(handler, { run, jobType });
}

/** 入队周期清理任务：dedupeKey 命中活跃任务时不会重复入队（作用域与 handler 一致）。 */
export function scheduleAudioCleanup(queue: JobEnqueuePort, scope: string, at?: Date): Promise<string> {
  return queue.enqueue({
    jobType: audioCleanupJobType(scope),
    payload: {},
    dedupeKey: 'audio-cleanup',
    ...(at ? { runAt: at } : {}),
  });
}
