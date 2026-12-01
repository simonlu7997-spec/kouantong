/**
 * @ktt/api / bootstrap / startup-checks —— 启动期关键依赖拒绝检查（ARCH_SPEC §2.3 / 审查 P1-13）。
 *
 * 冻结基线 §2.3：「API 启动时必须检查数据库迁移版本、pgvector 扩展与关键环境变量；失败则拒绝对外服务。」
 * 本模块在对外监听之前运行，任一关键项失败即抛出可读错误并拒绝启动（不带病上线）。
 *
 * 覆盖：
 *  - 数据库连通（DATABASE_URL）；
 *  - 迁移「账本 vs 迁移文件集合」严格比对：pending / drift / missing 一律拒绝；
 *  - 关键扩展（ARCH_SPEC §6：vector / pgcrypto / citext）；
 *  - 关键业务表齐备（DOMAIN_TABLES）。
 *
 * 环境变量层面的拒绝（生产密钥、真实供应商缺凭据）在 @ktt/config 的 schema superRefine 完成，
 * 由 createRuntime() → loadProjectEnv() 在更早阶段抛出 EnvValidationError。
 */
import {
  DOMAIN_TABLES,
  MigrationDriftError,
  MigrationPendingError,
  assertMigrationsUpToDate,
  migrationsDir,
} from '@ktt/db';

export interface Queryable {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}

export interface StartupPrerequisiteIssue {
  check: string;
  detail: string;
}

/** 启动前置检查失败：聚合全部问题，给出可读原因（不逐条 early-return，便于一次定位）。 */
export class StartupPrerequisiteError extends Error {
  readonly issues: readonly StartupPrerequisiteIssue[];

  constructor(issues: readonly StartupPrerequisiteIssue[]) {
    super(
      'API 启动前置检查失败（ARCH_SPEC §2.3：失败则拒绝对外服务）：\n' +
        issues.map((issue) => '  - [' + issue.check + '] ' + issue.detail).join('\n'),
    );
    this.name = 'StartupPrerequisiteError';
    this.issues = issues;
  }
}

export interface StartupCheckReport {
  migrationsApplied: number;
  extensions: string[];
  tables: number;
}

export interface StartupCheckDeps {
  pool: Queryable;
  /** 迁移目录（默认 @ktt/db 的 packages/db/migrations）。 */
  migrationsDir?: string;
  /** 必需扩展（默认 vector/pgcrypto/citext）。 */
  requiredExtensions?: readonly string[];
  /** 必需表（默认 DOMAIN_TABLES）。 */
  requiredTables?: readonly string[];
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function assertStartupPrerequisites(
  deps: StartupCheckDeps,
): Promise<StartupCheckReport> {
  const issues: StartupPrerequisiteIssue[] = [];
  const dir = deps.migrationsDir ?? migrationsDir();
  const requiredExtensions = deps.requiredExtensions ?? ['vector', 'pgcrypto', 'citext'];
  const requiredTables = deps.requiredTables ?? DOMAIN_TABLES;

  // 1. 数据库连通（迁移与扩展检查均依赖它）。
  try {
    await deps.pool.query('SELECT 1');
  } catch (error) {
    throw new StartupPrerequisiteError([
      { check: 'database', detail: '无法连接 PostgreSQL（检查 DATABASE_URL）：' + describe(error) },
    ]);
  }

  // 2. 迁移版本：账本与迁移文件集合必须一致，任何待应用/漂移/缺失都拒绝启动。
  let migrationsApplied = 0;
  try {
    const status = await assertMigrationsUpToDate(deps.pool as never, dir);
    migrationsApplied = status.applied.length;
  } catch (error) {
    if (error instanceof MigrationPendingError) {
      issues.push({ check: 'migrations', detail: '存在待应用迁移：' + error.pending.join(', ') });
    } else if (error instanceof MigrationDriftError) {
      issues.push({
        check: 'migrations',
        detail:
          '迁移漂移/缺失：drifted=[' + error.drifted.join(', ') + '] missing=[' + error.missing.join(', ') + ']',
      });
    } else {
      issues.push({ check: 'migrations', detail: '无法读取迁移账本（请先 pnpm db:migrate）：' + describe(error) });
    }
  }

  // 3. 关键扩展（pgvector 等）。
  let extensions: string[] = [];
  try {
    const result = await deps.pool.query('SELECT extname FROM pg_extension');
    const present = new Set(result.rows.map((row) => String(row.extname)));
    extensions = [...present].sort();
    const missing = requiredExtensions.filter((name) => !present.has(name));
    if (missing.length > 0) {
      issues.push({ check: 'extensions', detail: '缺少必需扩展：' + missing.join(', ') });
    }
  } catch (error) {
    issues.push({ check: 'extensions', detail: '无法读取数据库扩展：' + describe(error) });
  }

  // 4. 关键业务表齐备。
  let tables = 0;
  try {
    const result = await deps.pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
    const present = new Set(result.rows.map((row) => String(row.tablename)));
    const missing = requiredTables.filter((name) => !present.has(name));
    tables = requiredTables.length - missing.length;
    if (missing.length > 0) {
      const shown = missing.slice(0, 8).join(', ');
      issues.push({
        check: 'tables',
        detail: '缺少关键表 ' + missing.length + ' 张：' + shown + (missing.length > 8 ? ' …' : ''),
      });
    }
  } catch (error) {
    issues.push({ check: 'tables', detail: '无法读取数据库表清单：' + describe(error) });
  }

  if (issues.length > 0) throw new StartupPrerequisiteError(issues);
  return { migrationsApplied, extensions, tables };
}
