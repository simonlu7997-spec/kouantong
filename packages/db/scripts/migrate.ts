/**
 * pnpm db:migrate —— 应用全部未执行的迁移（幂等；重复执行不重复应用）。
 * 可选 --seed 同步执行开发种子。
 */
import pg from 'pg';
import { applyMigrations, listMigrationFiles } from '../src/migrator.ts';
import { connectOptions, loadProjectEnv, migrationsDir } from './_env.ts';
import { runSeed } from '../seeds/seed.ts';

async function main(): Promise<void> {
  const env = loadProjectEnv();
  const dir = migrationsDir();
  const files = await listMigrationFiles(dir);
  const pool = new pg.Pool({ connectionString: connectOptions(env).connectionString, max: 2 });
  try {
    const result = await applyMigrations(pool, dir, { onProgress: (m) => console.log('[db:migrate] ' + m) });
    console.log('[db:migrate] 发现迁移文件 ' + files.length + ' 个');
    console.log('[db:migrate] 本次应用：' + (result.applied.length ? result.applied.join(', ') : '(无)'));
    console.log('[db:migrate] 账本已应用：' + result.status.applied.length + ' 个');
    if (process.argv.includes('--seed')) {
      await runSeed(pool);
      console.log('[db:migrate] 种子已同步');
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error('[db:migrate] 失败：', error);
  process.exitCode = 1;
});
