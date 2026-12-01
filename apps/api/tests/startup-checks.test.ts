/**
 * apps/api/tests/startup-checks —— 启动期关键依赖拒绝检查（审查 P1-13 / ARCH_SPEC §2.3）。
 *
 * 以假 Pool 覆盖每条拒绝路径（不依赖真实数据库），并断言错误可读；
 * 真实数据库的正例在 tests/integration/startup-prerequisites.test.ts。
 */
import { describe, expect, it } from 'vitest';
import { DOMAIN_TABLES, checksumOf, listMigrationFiles, migrationsDir } from '@ktt/db';
import {
  StartupPrerequisiteError,
  assertStartupPrerequisites,
  type Queryable,
} from '../src/bootstrap/startup-checks.ts';

interface FakeConfig {
  ledger: { name: string; checksum: string }[];
  extensions: string[];
  tables: string[];
  failSelect1?: boolean;
}

function fakePool(config: FakeConfig): Queryable {
  return {
    async query(text: string) {
      if (config.failSelect1 && text.includes('SELECT 1')) {
        throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
      }
      if (text.includes('CREATE TABLE IF NOT EXISTS schema_migrations')) return { rows: [] };
      if (text.includes('FROM schema_migrations')) {
        return {
          rows: config.ledger.map((row) => ({
            name: row.name,
            checksum: row.checksum,
            applied_at: new Date(),
            execution_ms: 0,
          })),
        };
      }
      if (text.includes('FROM pg_extension')) return { rows: config.extensions.map((extname) => ({ extname })) };
      if (text.includes('FROM pg_tables')) return { rows: config.tables.map((tablename) => ({ tablename })) };
      return { rows: [] };
    },
  };
}

async function goodLedger() {
  const files = await listMigrationFiles(migrationsDir());
  return files.map((file) => ({ name: file.name, checksum: file.checksum }));
}

const GOOD_EXTENSIONS = ['citext', 'pgcrypto', 'vector'];

function goodTables(): string[] {
  return [...DOMAIN_TABLES, 'schema_migrations'];
}

async function expectIssue(pool: Queryable, ...fragments: string[]): Promise<void> {
  const error = await assertStartupPrerequisites({ pool }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(StartupPrerequisiteError);
  const message = (error as Error).message;
  for (const fragment of fragments) expect(message).toContain(fragment);
}

describe('assertStartupPrerequisites 拒绝路径（负例）', () => {
  it('数据库不可达：拒绝并给出 DATABASE_URL 提示', async () => {
    await expectIssue(
      fakePool({ ledger: [], extensions: GOOD_EXTENSIONS, tables: goodTables(), failSelect1: true }),
      '[database]',
      'DATABASE_URL',
    );
  });

  it('存在待应用迁移：拒绝（不对外服务）', async () => {
    await expectIssue(
      fakePool({ ledger: [], extensions: GOOD_EXTENSIONS, tables: goodTables() }),
      '[migrations]',
      '待应用迁移',
    );
  });

  it('迁移漂移（校验和不一致）：拒绝', async () => {
    const files = await listMigrationFiles(migrationsDir());
    await expectIssue(
      fakePool({
        ledger: files.map((file) => ({ name: file.name, checksum: 'deadbeef'.repeat(8) })),
        extensions: GOOD_EXTENSIONS,
        tables: goodTables(),
      }),
      '[migrations]',
      '迁移漂移',
    );
  });

  it('账本记录但迁移文件缺失：拒绝', async () => {
    await expectIssue(
      fakePool({
        ledger: [{ name: '209901010000_ghost.sql', checksum: 'x' }],
        extensions: GOOD_EXTENSIONS,
        tables: goodTables(),
      }),
      '[migrations]',
      'missing=[209901010000_ghost.sql]',
    );
  });

  it('缺 pgvector 扩展：拒绝', async () => {
    await expectIssue(
      fakePool({ ledger: await goodLedger(), extensions: ['pgcrypto', 'citext'], tables: goodTables() }),
      '[extensions]',
      'vector',
    );
  });

  it('关键表缺失：拒绝并列出缺失表', async () => {
    await expectIssue(
      fakePool({ ledger: await goodLedger(), extensions: GOOD_EXTENSIONS, tables: ['visitors'] }),
      '[tables]',
      '缺少关键表',
    );
  });

  it('多个问题聚合输出（不 early-return）', async () => {
    const error = await assertStartupPrerequisites({
      pool: fakePool({ ledger: [], extensions: [], tables: [] }),
    }).catch((e: unknown) => e);
    const message = (error as Error).message;
    expect(message).toContain('[migrations]');
    expect(message).toContain('[extensions]');
    expect(message).toContain('[tables]');
  });
});

describe('assertStartupPrerequisites 正例', () => {
  it('迁移已应用、扩展与关键表齐备：通过并返回报告', async () => {
    const report = await assertStartupPrerequisites({
      pool: fakePool({ ledger: await goodLedger(), extensions: GOOD_EXTENSIONS, tables: goodTables() }),
    });
    expect(report.migrationsApplied).toBeGreaterThanOrEqual(1);
    expect(report.extensions).toContain('vector');
    expect(report.tables).toBe(DOMAIN_TABLES.length);
  });

  it('迁移校验和与文件一致（真实 checksum 计算路径）', async () => {
    const files = await listMigrationFiles(migrationsDir());
    expect(files[0]?.checksum).toBe(checksumOf(files[0]?.sql ?? ''));
  });
});
