import { Kysely, PostgresDialect, type Transaction } from 'kysely';
import pg from 'pg';
import type { Database } from './types.ts';

/** 连接参数：由调用方从 @ktt/config 的 Env 显式构造，避免隐式读取全局状态。 */
export interface DbConnectOptions {
  connectionString: string;
  max?: number;
  statementTimeoutMs?: number;
  idleTimeoutMs?: number;
  applicationName?: string;
}

/** 数据库上下文：原始 pg Pool（迁移/健康检查用）与 Kysely 查询器（业务用）。 */
export interface DbContext {
  pool: pg.Pool;
  db: Kysely<Database>;
  close(): Promise<void>;
}

export function createPool(options: DbConnectOptions): pg.Pool {
  return new pg.Pool({
    connectionString: options.connectionString,
    max: options.max ?? 10,
    idleTimeoutMillis: options.idleTimeoutMs ?? 30000,
    statement_timeout: options.statementTimeoutMs ?? 5000,
    application_name: options.applicationName ?? 'kouantong',
  });
}

export function createKysely(pool: pg.Pool): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
  });
}

export function createDbContext(options: DbConnectOptions): DbContext {
  const pool = createPool(options);
  const db = createKysely(pool);
  let closed = false;
  return {
    pool,
    db,
    // Kysely 的 destroy() 会连带关闭其 dialect 持有的 pool；此处保证幂等且不重复 end。
    async close() {
      if (closed) return;
      closed = true;
      await db.destroy();
    },
  };
}

/** 快捷：在一个连接池上开启事务并返回事务对象（供测试与脚本复用）。 */
export async function beginTransaction(
  db: Kysely<Database>,
): Promise<Transaction<Database>> {
  return db.startTransaction().execute();
}
