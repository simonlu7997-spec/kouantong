/**
 * pnpm db:reset —— 重建本地数据库结构（仅开发/测试；不删除数据库本身）。
 * 步骤：DROP SCHEMA public CASCADE -> CREATE SCHEMA public -> 重建扩展（与 initdb 同一 SQL 文件）。
 */
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { connectOptions, extensionsSqlPath, loadProjectEnv } from './_env.ts';

async function main(): Promise<void> {
  const env = loadProjectEnv();
  const extensionsSql = await readFile(extensionsSqlPath(), 'utf8');
  const client = new pg.Client({ connectionString: connectOptions(env).connectionString });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    await client.query(extensionsSql);
    const result = await client.query<{ extname: string; extversion: string }>(
      'SELECT extname, extversion FROM pg_extension ORDER BY extname',
    );
    console.log('[db:reset] schema public 已重建');
    for (const row of result.rows) {
      console.log('[db:reset] extension ' + row.extname + '=' + row.extversion);
    }
    const tables = await client.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM pg_tables WHERE schemaname = 'public'",
    );
    console.log('[db:reset] public 表数量：' + (tables.rows[0]?.count ?? '0') + '（期望 0，等待迁移）');
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error('[db:reset] 失败：', error);
  process.exitCode = 1;
});
