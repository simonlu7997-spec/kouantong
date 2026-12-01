/** @ktt/db 错误类型（ARCH_SPEC §6.4 迁移与种子策略）。 */

/** 数据库层基础错误：携带底层 cause，便于日志与排障。 */
export class DbError extends Error {
  override readonly cause: unknown;

  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message);
    this.name = 'DbError';
    this.cause = options.cause;
  }
}

/** 迁移执行失败：当前文件已回滚，账本不写入。 */
export class MigrationError extends DbError {
  readonly migrationName: string;

  constructor(migrationName: string, message: string, options: { cause?: unknown } = {}) {
    super('迁移 ' + migrationName + ' 执行失败：' + message, options);
    this.name = 'MigrationError';
    this.migrationName = migrationName;
  }
}

/** 已应用迁移文件的校验和发生变化（禁止静默改写历史）。 */
export class MigrationDriftError extends DbError {
  readonly drifted: readonly string[];
  readonly missing: readonly string[];

  constructor(drifted: readonly string[], missing: readonly string[]) {
    super(
      '检测到迁移漂移：已应用文件校验和不一致 [' +
        drifted.join(', ') +
        ']，账本记录但文件缺失 [' +
        missing.join(', ') +
        ']',
    );
    this.name = 'MigrationDriftError';
    this.drifted = drifted;
    this.missing = missing;
  }
}

/** 存在未应用的迁移文件（db:check 失败）。 */
export class MigrationPendingError extends DbError {
  readonly pending: readonly string[];

  constructor(pending: readonly string[]) {
    super('存在未应用的迁移：' + pending.join(', '));
    this.name = 'MigrationPendingError';
    this.pending = pending;
  }
}

/** 数据库结构未达到就绪状态（/health/ready 使用）。 */
export class DatabaseNotReadyError extends DbError {
  readonly reasons: readonly string[];

  constructor(reasons: readonly string[]) {
    super('数据库未就绪：' + reasons.join('；'));
    this.name = 'DatabaseNotReadyError';
    this.reasons = reasons;
  }
}
