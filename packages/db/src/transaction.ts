import type { Kysely, Transaction } from 'kysely';
import type { Database } from './types.ts';

/** 可以执行查询的两种载体：根连接或已开启的事务。 */
export type DbExecutor = Kysely<Database> | Transaction<Database>;

/** 判断执行器是否处于事务中。 */
export function isTransaction(executor: DbExecutor): executor is Transaction<Database> {
  return (executor as unknown as { isTransaction?: boolean }).isTransaction === true;
}

/**
 * 在“根连接”上开启单事务执行；若传入的已是事务则复用（支持嵌套组合）。
 * scopeFor 用事务执行器构造事务内的一整套端口，fn 在事务内运行，抛错即整体回滚（P1-1）。
 */
export function runInUnitOfWork<TScope, T>(
  executor: DbExecutor,
  scopeFor: (tx: DbExecutor) => TScope,
  fn: (scope: TScope) => Promise<T>,
): Promise<T> {
  return runTransactionally(executor, (tx) => fn(scopeFor(tx)));
}

/**
 * 在单个事务内执行 fn（ARCH_SPEC §4.3 规则 7：跨域副作用必须与业务写入同事务）。
 * 抛错即整体回滚。
 */
export async function withTransaction<T>(
  db: Kysely<Database>,
  fn: (trx: Transaction<Database>) => Promise<T>,
): Promise<T> {
  return db.transaction().execute(fn);
}

/** 若已是事务则复用，否则新开事务：便于仓储方法可组合。 */
export async function runTransactionally<T>(
  executor: DbExecutor,
  fn: (trx: DbExecutor) => Promise<T>,
): Promise<T> {
  if (isTransaction(executor)) {
    return fn(executor);
  }
  return executor.transaction().execute((trx) => fn(trx));
}

/** 以 SERIALIZABLE 隔离级别重试事务：用于库存占用等高并发场景（Task 9 起使用）。 */
export async function withSerializableTransaction<T>(
  db: Kysely<Database>,
  fn: (trx: Transaction<Database>) => Promise<T>,
  options: { maxAttempts?: number } = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      return await db
        .transaction()
        .setIsolationLevel('serializable')
        .execute(fn);
    } catch (error) {
      const code = (error as { code?: string }).code;
      const retryable = code === '40001' || code === '40P01';
      if (!retryable || attempt >= maxAttempts) throw error;
    }
  }
}
