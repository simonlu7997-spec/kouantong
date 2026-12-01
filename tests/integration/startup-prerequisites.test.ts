/**
 * 集成测试：启动期关键依赖检查在真实数据库上的正例（审查 P1-13 / ARCH_SPEC §2.3）。
 * 负例（迁移漂移/待应用/缺扩展/缺表/不可达）在 apps/api/tests/startup-checks.test.ts 用假 Pool 覆盖。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DOMAIN_TABLES } from '../../packages/db/src/index.ts';
import { loadProjectEnv } from '../../packages/config/src/index.ts';
import { createDbContext, type DbContext } from '../../packages/db/src/index.ts';
import { assertStartupPrerequisites } from '../../apps/api/src/bootstrap/startup-checks.ts';

const env = loadProjectEnv({ NODE_ENV: 'test' });
let context: DbContext;

beforeAll(async () => {
  context = createDbContext({ connectionString: env.DATABASE_URL, max: 2, applicationName: 'ktt-it-startup' });
  await context.pool.query('SELECT 1');
});

afterAll(async () => {
  await context.close();
});

describe('启动前置检查（真实数据库）', () => {
  it('迁移已应用、pgvector 扩展与关键表齐备：通过并返回报告', async () => {
    const report = await assertStartupPrerequisites({ pool: context.pool });
    expect(report.migrationsApplied).toBeGreaterThanOrEqual(1);
    expect(report.extensions).toEqual(expect.arrayContaining(['vector', 'pgcrypto', 'citext']));
    expect(report.tables).toBe(DOMAIN_TABLES.length);
  });

  it('缺 pgvector 扩展时报错并指明扩展名（真实库 + 收窄必需项）', async () => {
    await expect(
      assertStartupPrerequisites({ pool: context.pool, requiredExtensions: ['nonexistent_ext'] }),
    ).rejects.toThrowError(/nonexistent_ext/);
  });
});
