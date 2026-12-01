import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { MigrationDriftError, MigrationError, MigrationPendingError } from './errors.ts';

/** migrations/ 下的迁移文件命名规则（ARCH_SPEC §6.4）：YYYYMMDDHHMM_<name>.sql */
export const MIGRATION_FILE_PATTERN = /^\d{12}_[a-z0-9_]+\.sql$/;

/**
 * 迁移目录的绝对路径（相对本文件解析，运行位置无关）。
 * 供 API 启动期严格比对（审查 P1-13）与 db:check 复用。
 */
export function migrationsDir(): string {
  return fileURLToPath(new URL('../migrations/', import.meta.url));
}

export interface MigrationFile {
  name: string;
  path: string;
  checksum: string;
  sql: string;
}

export interface AppliedMigration {
  name: string;
  checksum: string;
  appliedAt: Date;
  executionMs: number;
}

export interface MigrationStatus {
  applied: AppliedMigration[];
  pending: string[];
  drifted: string[];
  missing: string[];
}

const LEDGER_DDL = [
  'CREATE TABLE IF NOT EXISTS schema_migrations (',
  '  name text PRIMARY KEY,',
  '  checksum char(64) NOT NULL,',
  '  applied_at timestamptz NOT NULL DEFAULT now(),',
  '  execution_ms integer NOT NULL DEFAULT 0',
  ')',
].join('\n');

export function checksumOf(sqlText: string): string {
  return createHash('sha256').update(sqlText, 'utf8').digest('hex');
}

/** 读取并校验迁移目录；返回按文件名升序的文件列表。 */
export async function listMigrationFiles(dir: string): Promise<MigrationFile[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort();
  const files: MigrationFile[] = [];
  for (const name of names) {
    if (!MIGRATION_FILE_PATTERN.test(name)) {
      throw new MigrationError(name, '文件名不符合 YYYYMMDDHHMM_<name>.sql 规则');
    }
    const path = join(dir, name);
    const sql = await readFile(path, 'utf8');
    files.push({ name, path, checksum: checksumOf(sql), sql });
  }
  return files;
}

/**
 * 去掉迁移文件最外层的 BEGIN;/COMMIT; 事务控制语句。
 * 文件其余内容与 ARCH_SPEC §6.2 DDL 逐字一致；外层事务由 migrator 统一开启，
 * 以便"DDL + 账本写入"原子提交（失败即整体回滚）。
 */
export function stripOuterTransaction(sqlText: string): string {
  return sqlText
    .replace(/^\s*BEGIN\s*;\s*/i, '')
    .replace(/COMMIT\s*;\s*$/i, '')
    .trim();
}

export async function ensureLedger(pool: pg.Pool): Promise<void> {
  await pool.query(LEDGER_DDL);
}

export async function readApplied(pool: pg.Pool): Promise<AppliedMigration[]> {
  const result = await pool.query<{
    name: string;
    checksum: string;
    applied_at: Date;
    execution_ms: number;
  }>('SELECT name, checksum, applied_at, execution_ms FROM schema_migrations ORDER BY name');
  return result.rows.map((row) => ({
    name: row.name,
    checksum: row.checksum,
    appliedAt: row.applied_at,
    executionMs: row.execution_ms,
  }));
}

/** 计算 待应用 / 漂移 / 缺失 三类差异。 */
export async function migrationStatus(pool: pg.Pool, dir: string): Promise<MigrationStatus> {
  await ensureLedger(pool);
  const files = await listMigrationFiles(dir);
  const applied = await readApplied(pool);
  const byName = new Map(files.map((file) => [file.name, file]));
  const appliedNames = new Set(applied.map((row) => row.name));

  const pending: string[] = [];
  for (const file of files) {
    if (!appliedNames.has(file.name)) pending.push(file.name);
  }

  const drifted: string[] = [];
  const missing: string[] = [];
  for (const row of applied) {
    const file = byName.get(row.name);
    if (!file) {
      missing.push(row.name);
      continue;
    }
    if (file.checksum !== row.checksum) drifted.push(row.name);
  }

  return { applied, pending, drifted, missing };
}

export interface ApplyResult {
  applied: string[];
  skipped: string[];
  status: MigrationStatus;
}

export interface ApplyOptions {
  /** 只计算不执行（CI 与人工预检）。 */
  dryRun?: boolean;
  /** 每步执行的日志回调。 */
  onProgress?: (message: string) => void;
}

/**
 * 应用所有未执行的迁移。保护策略（ARCH_SPEC §6.4 "可重复检测但不重复执行"）：
 * 1. 已应用文件校验和变化 → 抛 MigrationDriftError，绝不静默覆盖；
 * 2. 账本存在但文件缺失 → 同样视为漂移；
 * 3. 每个文件在一个事务内执行，成功后才写账本，失败整体回滚。
 */
export async function applyMigrations(
  pool: pg.Pool,
  dir: string,
  options: ApplyOptions = {},
): Promise<ApplyResult> {
  const before = await migrationStatus(pool, dir);
  if (before.drifted.length > 0 || before.missing.length > 0) {
    throw new MigrationDriftError(before.drifted, before.missing);
  }
  if (options.dryRun) {
    return { applied: [], skipped: before.pending, status: before };
  }
  const files = await listMigrationFiles(dir);
  const appliedNames: string[] = [];
  for (const file of files) {
    if (!before.pending.includes(file.name)) continue;
    const startedAt = Date.now();
    options.onProgress?.('applying ' + file.name);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(stripOuterTransaction(file.sql));
      await client.query(
        'INSERT INTO schema_migrations (name, checksum, execution_ms) VALUES ($1, $2, $3)',
        [file.name, file.checksum, Date.now() - startedAt],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new MigrationError(file.name, (error as Error).message, { cause: error });
    } finally {
      client.release();
    }
    appliedNames.push(file.name);
  }
  const after = await migrationStatus(pool, dir);
  if (after.drifted.length > 0 || after.missing.length > 0) {
    throw new MigrationDriftError(after.drifted, after.missing);
  }
  return {
    applied: appliedNames,
    skipped: after.pending,
    status: after,
  };
}

/** db:check 使用的强校验：不允许存在待应用或漂移的迁移。 */
export async function assertMigrationsUpToDate(pool: pg.Pool, dir: string): Promise<MigrationStatus> {
  const status = await migrationStatus(pool, dir);
  if (status.drifted.length > 0 || status.missing.length > 0) {
    throw new MigrationDriftError(status.drifted, status.missing);
  }
  if (status.pending.length > 0) {
    throw new MigrationPendingError(status.pending);
  }
  return status;
}
