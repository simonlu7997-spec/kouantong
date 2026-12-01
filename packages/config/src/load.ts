import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { EnvValidationError, formatEnvIssues } from './errors.ts';
import { envSchema, type Env } from './schema.ts';

export type EnvSource = Record<string, string | undefined>;

/** 从 start 向上查找仓库根（存在 pnpm-workspace.yaml 的目录）。 */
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
 * 载入仓库根 .env（若存在；可用 KTT_ENV_FILE 覆盖）后解析环境变量。
 * 密钥只来自 0600 环境文件或进程环境；.env 已被 .gitignore 排除。
 */
export function loadProjectEnv(overrides: EnvSource = {}): Env {
  const envFile = process.env.KTT_ENV_FILE ?? join(findRepoRoot(), '.env');
  if (existsSync(envFile) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envFile);
  }
  return loadEnv(overrides);
}

/**
 * 解析并校验环境变量；失败时抛出 `EnvValidationError`（API 启动期应据此拒绝服务）。
 */
export function parseEnv(source: EnvSource = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError(formatEnvIssues(result.error));
  }
  return result.data;
}

/** 以 `process.env` 为基底，叠加显式覆盖项（测试与脚本用）。 */
export function loadEnv(overrides: EnvSource = {}): Env {
  return parseEnv({ ...process.env, ...overrides });
}

const SENSITIVE_KEY_PATTERN = /(KEY|SECRET|PEPPER|TOKEN|PASSWORD|PRIVATE)/i;

/** 生成可安全写入日志的环境快照（密钥类一律替换为 [redacted]）。 */
export function redactEnv(env: Env): Record<string, string> {
  const snapshot: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    snapshot[key] =
      SENSITIVE_KEY_PATTERN.test(key) && typeof value === 'string' ? '[redacted]' : String(value);
  }
  return snapshot;
}
