#!/usr/bin/env node
/**
 * packages/db/scripts/prepare-test-db.mts —— 准备独立集成测试库（幂等）。
 *
 * 为什么：集成测试长期跑在开发库上，累积演示数据会把「计数/分页/上限」类断言拖红，
 * 导致无法区分「代码坏了」与「库脏了」。
 *
 * 做法：从 DATABASE_URL 派生测试库名（末段加 _test，可用 KTT_TEST_DATABASE_URL 覆盖），
 * 不存在则创建，然后应用全部迁移。
 *
 * 用法：node --no-warnings scripts/prepare-test-db.mts
 */
import pg from 'pg';
import process from 'node:process';
import { applyMigrations } from '../src/migrator.ts';
import { loadProjectEnv, migrationsDir } from './_env.ts';
import { deriveTestDatabaseUrl } from './test-db-url.mts';

async function ensureDatabase(baseUrl: string, testUrl: string): Promise<string> {
  const admin = new URL(baseUrl);
  admin.pathname = '/postgres';
  const adminPool = new pg.Pool({ connectionString: admin.toString(), max: 1 });
  const name = new URL(testUrl).pathname.replace(/^\//, '');
  try {
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error('非法测试库名：' + name);
    const exists = await adminPool.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (exists.rowCount === 0) {
      await adminPool.query('CREATE DATABASE ' + name);
      console.log('[prepare-test-db] 已创建数据库 ' + name);
    } else {
      console.log('[prepare-test-db] 数据库已存在 ' + name);
    }
  } finally {
    await adminPool.end();
  }
  return name;
}

async function main(): Promise<void> {
  const env = loadProjectEnv();
  const testUrl = deriveTestDatabaseUrl(env.DATABASE_URL, process.env.KTT_TEST_DATABASE_URL);
  const name = await ensureDatabase(env.DATABASE_URL, testUrl);

  const pool = new pg.Pool({ connectionString: testUrl, max: 2 });
  try {
    const result = await applyMigrations(pool, migrationsDir(), {
      onProgress: (message) => console.log('[prepare-test-db] ' + message),
    });
    console.log(
      '[prepare-test-db] 迁移完成 账本=' +
        result.status.applied.length +
        ' 本次应用=' +
        (result.applied.length ? result.applied.join(', ') : '(无)'),
    );
  } finally {
    await pool.end();
  }
  console.log('[prepare-test-db] READY db=' + name);
}

main().catch((error: unknown) => {
  console.error('[prepare-test-db] 失败：', error);
  process.exitCode = 1;
});
