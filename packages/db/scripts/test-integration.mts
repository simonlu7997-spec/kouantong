#!/usr/bin/env node
/**
 * packages/db/scripts/test-integration.mts —— 在**独立测试库**上跑集成测试。
 *
 * 顺序：准备（建库 + 迁移）→ 用测试库连接串启动 vitest → 透传退出码。
 * 测试库连接串只来自 .env 派生或 KTT_TEST_DATABASE_URL，不写死口令。
 */
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';
import { loadProjectEnv } from './_env.ts';
import { deriveTestDatabaseUrl } from './test-db-url.mts';

const here = path.dirname(fileURLToPath(import.meta.url));
// here = packages/db/scripts → 仓库根是三层之上
const repoRoot = path.resolve(here, '../../..');

execFileSync(process.execPath, ['--no-warnings', path.join(here, 'prepare-test-db.mts')], {
  stdio: 'inherit',
  cwd: repoRoot,
});

const env = loadProjectEnv();
const testUrl = deriveTestDatabaseUrl(env.DATABASE_URL, process.env.KTT_TEST_DATABASE_URL);
console.log('[test:integration] DATABASE=' + new URL(testUrl).pathname.replace(/^\//, ''));

const child = spawn(
  process.execPath,
  [path.join(repoRoot, 'node_modules/vitest/vitest.mjs'), 'run', 'tests/integration', '--no-file-parallelism'],
  {
    stdio: 'inherit',
    cwd: repoRoot,
    env: { ...process.env, DATABASE_URL: testUrl, NODE_ENV: 'test' },
  },
);
child.on('exit', (code) => process.exit(code ?? 1));
