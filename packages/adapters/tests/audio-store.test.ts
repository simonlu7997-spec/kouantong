/**
 * packages/adapters/tests/audio-store —— 文件系统音频存储（审查 P1-6）。
 *
 * 覆盖：正常读写、24h 过期边界、索引损坏显式失败（不静默当空库）、孤儿回收。
 * 全部在项目内 artifacts/ 临时目录进行，测试结束清理。
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AudioIndexCorruptedError, FileSystemAudioAssetStore } from '../src/index.ts';

const baseDir = fileURLToPath(new URL('../../../artifacts/', import.meta.url));

let rootDir: string;
let store: FileSystemAudioAssetStore;

function put(id: string, expiresAtDate: Date, data = Buffer.from('audio-' + id)) {
  return store.put({
    id,
    visitorId: 'visitor-1',
    conversationId: null,
    locale: 'zh-CN',
    sha256: 'sha-' + id,
    mimeType: 'audio/wav',
    durationSeconds: 3,
    data,
    expiresAt: expiresAtDate,
  });
}

beforeEach(async () => {
  rootDir = path.join(baseDir, 'tmp-audio-store-' + randomUUID());
  store = new FileSystemAudioAssetStore({ rootDir });
});

afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true });
});

describe('FileSystemAudioAssetStore 正常路径', () => {
  it('put 写盘并在索引中可读', async () => {
    const expires = new Date(Date.now() + 60 * 60 * 1000);
    const record = await put('asset-1', expires);
    expect(record.id).toBe('asset-1');
    expect((await store.findById('asset-1'))?.expiresAt.toISOString()).toBe(expires.toISOString());
    expect((await readFile(path.join(store.dataDir, 'asset-1.wav'))).toString()).toBe('audio-asset-1');
  });

  it('列出的过期集合忽略已删除项', async () => {
    await put('live', new Date(Date.now() + 60 * 60 * 1000));
    await put('dead', new Date(Date.now() - 60 * 60 * 1000));
    const expired = await store.listExpired({ now: new Date() });
    expect(expired.map((record) => record.id)).toEqual(['dead']);
  });
});

describe('24h 保留边界（§2.4）', () => {
  it('恰好到期视为过期；到期前 1ms 不过期；未来时间戳不过期', async () => {
    const createdAt = new Date('2026-10-08T12:00:00.000Z');
    const exactly = new Date(createdAt.getTime() + 24 * 60 * 60 * 1000);
    await put('exact', exactly);
    await put('future', new Date('2026-12-01T00:00:00.000Z'));

    const atDeadline = (await store.listExpired({ now: exactly })).map((r) => r.id);
    expect(atDeadline).toEqual(['exact']);

    const beforeDeadline = (await store.listExpired({ now: new Date(exactly.getTime() - 1) })).map((r) => r.id);
    expect(beforeDeadline).toEqual([]);
  });

  it('时钟漂移：now 早于 createdAt 时不判过期', async () => {
    await put('skew', new Date('2026-10-08T13:00:00.000Z'));
    const expired = await store.listExpired({ now: new Date('2026-10-08T11:00:00.000Z') });
    expect(expired).toEqual([]);
  });
});

describe('孤儿回收（审查 P1-6）', () => {
  it('回收索引之外的残留文件，保留活跃文件', async () => {
    await put('active', new Date(Date.now() + 60 * 60 * 1000));
    await put('gone', new Date(Date.now() + 60 * 60 * 1000));
    await store.markDeleted('gone', new Date());

    // 模拟 put 半途失败：数据文件已写、索引未落盘 → 游离文件。
    await mkdir(store.dataDir, { recursive: true });
    await writeFile(path.join(store.dataDir, 'orphan.wav'), Buffer.from('stray'));

    const removed = await store.sweepOrphans(new Date());
    expect(removed).toBe(1);
    await expect(stat(path.join(store.dataDir, 'orphan.wav'))).rejects.toThrow();
    // markDeleted 已即时删除数据文件；活跃文件不得被回收。
    await expect(stat(path.join(store.dataDir, 'gone.wav'))).rejects.toThrow();
    await expect(stat(path.join(store.dataDir, 'active.wav'))).resolves.toBeTruthy();
  });

  it('回收「已标记删除但文件仍在」的残留（索引写与文件删除之间崩溃）', async () => {
    const record = await put('stale', new Date(Date.now() + 60 * 60 * 1000));
    // 手工构造：索引标记 deletedAt 但数据文件仍在磁盘。
    const { readFile: rf, writeFile: wf } = await import('node:fs/promises');
    const index = JSON.parse(await rf(store.indexFile, 'utf8')) as { assets: { id: string; deletedAt: string | null }[] };
    const row = index.assets.find((asset) => asset.id === 'stale');
    if (row) row.deletedAt = new Date().toISOString();
    await wf(store.indexFile, JSON.stringify(index, null, 2), 'utf8');
    await expect(stat(record.storagePath)).resolves.toBeTruthy();

    const fresh = new FileSystemAudioAssetStore({ rootDir });
    const removed = await fresh.sweepOrphans(new Date());
    expect(removed).toBe(1);
    await expect(stat(record.storagePath)).rejects.toThrow();
  });
});

describe('索引损坏显式失败（审查 P1-6：绝不静默当空库）', () => {
  it('索引不是合法 JSON 时读取抛 AudioIndexCorruptedError', async () => {
    await mkdir(rootDir, { recursive: true });
    await writeFile(path.join(rootDir, 'index.json'), '{ not-json', 'utf8');
    await expect(store.findById('x')).rejects.toBeInstanceOf(AudioIndexCorruptedError);
    await expect(store.listExpired({ now: new Date() })).rejects.toThrowError(/音频索引不可用/);
    await expect(store.sweepOrphans(new Date())).rejects.toBeInstanceOf(AudioIndexCorruptedError);
  });

  it('索引结构非法（assets 不是数组）时同样显式失败', async () => {
    await mkdir(rootDir, { recursive: true });
    await writeFile(path.join(rootDir, 'index.json'), JSON.stringify({ version: 1, assets: 'nope' }), 'utf8');
    await expect(store.findById('x')).rejects.toBeInstanceOf(AudioIndexCorruptedError);
  });

  it('索引文件缺失（首次运行）是合法空库，不抛错', async () => {
    expect(await store.findById('missing')).toBeNull();
    expect(await store.listExpired({ now: new Date() })).toEqual([]);
    expect(await store.sweepOrphans(new Date())).toBe(0);
  });
});
