/**
 * 集成测试：音频 24h 清理真实入队 -> 被消费者领取执行 -> 过期文件真实删除（审查 P1-6）。
 * 真实 PostgreSQL job_queue；音频文件在项目内 artifacts/ 临时目录，结束清理。
 *
 * 隔离说明（审查 P1-6 延伸）：job_queue 与同机运行的真实 API/worker 共享，清理任务按
 * **存储实例作用域** 隔离（job_type 由 createAudioCleanupHandler 派生）。本用例只入队/只领取
 * 指向自己临时存储根的任务，避免被其他消费者领走后「成功但什么都没删」。
 */
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, createRepositories, type DbContext, type Repositories } from '../../packages/db/src/index.ts';
import { FileSystemAudioAssetStore, AudioIndexCorruptedError } from '../../packages/adapters/src/index.ts';
import { createAudioCleanupHandler } from '../../packages/domain-communication/src/index.ts';
import { JobWorker, JobWorkerRunner, WorkerHeartbeat, systemClock } from '../../packages/jobs/src/index.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
const baseDir = fileURLToPath(new URL('../../artifacts/', import.meta.url));
const rootDir = path.join(baseDir, 'tmp-audio-cleanup-it-' + randomUUID());
const store = new FileSystemAudioAssetStore({ rootDir });

let context: DbContext;
let repositories: Repositories;
const createdJobIds: string[] = [];

async function waitFor(check: () => Promise<boolean>, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 4, applicationName: 'ktt-it-audio-cleanup' });
  repositories = createRepositories(context.db);
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  if (createdJobIds.length > 0) {
    await context.pool.query('DELETE FROM job_queue WHERE id = ANY($1::uuid[])', [createdJobIds]);
  }
  await context.close();
  await (await import('node:fs/promises')).rm(rootDir, { recursive: true, force: true });
});

describe('音频 24h 清理（真实 job_queue + 文件系统，审查 P1-6）', () => {
  it('入队 -> 被消费者消费 -> 过期文件真实删除、活跃文件保留', async () => {
    const expiredRecord = await store.put({
      id: randomUUID(),
      visitorId: randomUUID(),
      conversationId: null,
      locale: 'zh-CN',
      sha256: 'expired-sha',
      mimeType: 'audio/wav',
      durationSeconds: 3,
      data: Buffer.from('expired-audio'),
      expiresAt: new Date(Date.now() - 60 * 60 * 1000),
    });
    const activeRecord = await store.put({
      id: randomUUID(),
      visitorId: randomUUID(),
      conversationId: null,
      locale: 'zh-CN',
      sha256: 'active-sha',
      mimeType: 'audio/wav',
      durationSeconds: 3,
      data: Buffer.from('active-audio'),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await expect(stat(expiredRecord.storagePath)).resolves.toBeTruthy();

    const handler = createAudioCleanupHandler({
      assets: store,
      clock: systemClock,
      scope: store.rootDir,
    });
    const jobId = await repositories.jobs.enqueue({
      jobType: handler.jobType,
      payload: {},
      dedupeKey: 'it-audio-cleanup-' + randomUUID(),
    });
    createdJobIds.push(jobId);

    const worker = new JobWorker({
      queue: repositories.jobs,
      workerId: 'it-audio-cleanup-' + randomUUID().slice(0, 8),
      handlers: { [handler.jobType]: handler },
      clock: systemClock,
    });
    const runner = new JobWorkerRunner({
      worker,
      heartbeat: new WorkerHeartbeat({ staleMs: 30_000 }),
      pollIntervalMs: 25,
      batchSize: 5,
    });
    runner.start();
    try {
      const consumed = await waitFor(async () => {
        const res = await context.pool.query<{ status: string }>('SELECT status FROM job_queue WHERE id = $1', [jobId]);
        return res.rows[0]?.status === 'succeeded';
      });
      expect(consumed).toBe(true);
    } finally {
      await runner.stop();
    }

    // 过期文件真实从磁盘消失；活跃文件不受误删。
    await expect(stat(expiredRecord.storagePath)).rejects.toThrow();
    await expect(stat(activeRecord.storagePath)).resolves.toBeTruthy();
    expect((await store.findById(expiredRecord.id))?.deletedAt).not.toBeNull();
    expect((await store.findById(activeRecord.id))?.deletedAt).toBeNull();
  }, 20000);

  it('索引损坏时清理显式失败，不静默当空库', async () => {
    const broken = new FileSystemAudioAssetStore({ rootDir: path.join(baseDir, 'tmp-audio-broken-' + randomUUID()) });
    const { mkdir, writeFile, rm } = await import('node:fs/promises');
    await mkdir(broken.rootDir, { recursive: true });
    await writeFile(broken.indexFile, '{ corrupt', 'utf8');
    const handler = createAudioCleanupHandler({
      assets: broken,
      clock: systemClock,
      scope: broken.rootDir,
    });
    await expect(handler.run()).rejects.toBeInstanceOf(AudioIndexCorruptedError);
    await rm(broken.rootDir, { recursive: true, force: true });
  });
});
