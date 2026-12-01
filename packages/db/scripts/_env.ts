import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadEnv, type Env } from '@ktt/config';
import type { DbConnectOptions } from '../src/client.ts';

/** 从 cwd 向上查找仓库根（存在 pnpm-workspace.yaml 的目录）。 */
export function findRepoRoot(start: string = process.cwd()): string {
  let current = resolve(start);
  for (;;) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = dirname(current);
    if (parent === current) return resolve(start);
    current = parent;
  }
}

/**
 * 载入仓库根 .env（若存在）后解析环境变量。
 * 密钥只来自 0600 环境文件或进程环境；.env 已被 .gitignore 排除。
 */
export function loadProjectEnv(): Env {
  const envFile = process.env.KTT_ENV_FILE ?? join(findRepoRoot(), '.env');
  if (existsSync(envFile) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envFile);
  }
  return loadEnv();
}

export function connectOptions(env: Env): DbConnectOptions {
  return {
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    statementTimeoutMs: env.DATABASE_STATEMENT_TIMEOUT_MS,
    idleTimeoutMs: env.DATABASE_IDLE_TIMEOUT_MS,
    applicationName: 'kouantong-db-scripts',
  };
}

export function migrationsDir(): string {
  return fileURLToDir(new URL('../migrations/', import.meta.url));
}

export function seedsDir(): string {
  return fileURLToDir(new URL('../seeds/', import.meta.url));
}

function fileURLToDir(url: URL): string {
  return decodeURIComponent(url.pathname);
}

export function extensionsSqlPath(): string {
  return join(findRepoRoot(), 'infra/docker/postgres/initdb/01-extensions.sql');
}
