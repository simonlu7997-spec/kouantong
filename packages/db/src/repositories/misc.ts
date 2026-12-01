import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../types.ts';
import { toDate, toJsonObject, type AuditLogWrite, type IdempotencyRecord } from '../records.ts';

export type DbExecutor = Kysely<Database> | Transaction<Database>;

/** audit_logs 仓储：所有越权、资金、后台查看动作必须留痕（ARCH_SPEC §2.4）。 */
export class KyselyAuditLogRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async append(entry: AuditLogWrite): Promise<void> {
    await this.db
      .insertInto('audit_logs')
      .values({
        actor_type: entry.actorType,
        actor_id: entry.actorId,
        action: entry.action,
        resource_type: entry.resourceType,
        resource_id: entry.resourceId,
        request_id: entry.requestId,
        ip_hash: entry.ipHash,
        before_data: entry.beforeData ?? null,
        after_data: entry.afterData ?? null,
      })
      .execute();
  }

  async listByResource(resourceType: string, resourceId: string): Promise<number> {
    const rows = await this.db
      .selectFrom('audit_logs')
      .select('id')
      .where('resource_type', '=', resourceType)
      .where('resource_id', '=', resourceId)
      .execute();
    return rows.length;
  }
}

/**
 * idempotency_keys 仓储（ARCH_SPEC §7.1：同键不同请求体返回 KTT_1004）。
 * 真实写入时机与冲突判定在 Task 6 的幂等插件中串联。
 */
export class KyselyIdempotencyRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async find(scope: string, key: string): Promise<IdempotencyRecord | null> {
    const row = await this.db
      .selectFrom('idempotency_keys')
      .selectAll()
      .where('scope', '=', scope)
      .where('idempotency_key', '=', key)
      .executeTakeFirst();
    if (!row) return null;
    return {
      scope: row.scope,
      key: row.idempotency_key,
      requestHash: row.request_hash,
      responseStatus: row.response_status,
      responseBody: row.response_body,
      resourceId: row.resource_id,
      expiresAt: toDate(row.expires_at) ?? new Date(row.expires_at),
      createdAt: row.created_at,
    };
  }

  /** 抢占幂等键（并发去重的关键）：已存在则返回 false，不覆盖既有记录。 */
  async reserve(input: { scope: string; key: string; requestHash: string; expiresAt: Date }): Promise<boolean> {
    const row = await this.db
      .insertInto('idempotency_keys')
      .values({
        scope: input.scope,
        idempotency_key: input.key,
        request_hash: input.requestHash,
        response_status: null,
        response_body: null,
        resource_id: null,
        expires_at: input.expiresAt,
      })
      .onConflict((oc) => oc.columns(['scope', 'idempotency_key']).doNothing())
      .returning('scope')
      .executeTakeFirst();
    return row !== undefined;
  }

  /** 业务执行完成后回填响应；仅更新仍处于“未完成”状态的占用行。 */
  async complete(input: {
    scope: string;
    key: string;
    responseStatus: number;
    responseBody: unknown;
    resourceId: string | null;
  }): Promise<void> {
    await this.db
      .updateTable('idempotency_keys')
      .set({
        response_status: input.responseStatus,
        response_body: input.responseBody ?? null,
        resource_id: input.resourceId,
      })
      .where('scope', '=', input.scope)
      .where('idempotency_key', '=', input.key)
      .execute();
  }

  /** 归还幂等键（业务失败时调用，允许客户端用同一键重试）。 */
  async remove(scope: string, key: string): Promise<void> {
    await this.db
      .deleteFrom('idempotency_keys')
      .where('scope', '=', scope)
      .where('idempotency_key', '=', key)
      .execute();
  }

  async save(input: {
    scope: string;
    key: string;
    requestHash: string;
    responseStatus: number | null;
    responseBody: unknown;
    resourceId: string | null;
    expiresAt: Date;
  }): Promise<IdempotencyRecord> {
    const row = await this.db
      .insertInto('idempotency_keys')
      .values({
        scope: input.scope,
        idempotency_key: input.key,
        request_hash: input.requestHash,
        response_status: input.responseStatus,
        response_body: input.responseBody ?? null,
        resource_id: input.resourceId,
        expires_at: input.expiresAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return {
      scope: row.scope,
      key: row.idempotency_key,
      requestHash: row.request_hash,
      responseStatus: row.response_status,
      responseBody: row.response_body,
      resourceId: row.resource_id,
      expiresAt: toDate(row.expires_at) ?? new Date(row.expires_at),
      createdAt: row.created_at,
    };
  }
}

export interface OutboxEventRecord {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
  occurredAt: Date;
  publishedAt: Date | null;
  attemptCount: number;
}

type OutboxRow = {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: unknown;
  occurred_at: Date;
  published_at: Date | string | null;
  attempt_count: number;
};

function mapOutbox(row: OutboxRow): OutboxEventRecord {
  return {
    id: row.id,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    eventType: row.event_type,
    payload: toJsonObject(row.payload),
    occurredAt: row.occurred_at,
    publishedAt: toDate(row.published_at),
    attemptCount: row.attempt_count,
  };
}

/** outbox_events 仓储：跨域副作用与业务写入同事务（ARCH_SPEC §4.3 规则 7）。 */
export class KyselyOutboxRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async append(input: {
    aggregateType: string;
    aggregateId: string;
    eventType: string;
    payload: unknown;
  }): Promise<string> {
    const row = await this.db
      .insertInto('outbox_events')
      .values({
        aggregate_type: input.aggregateType,
        aggregate_id: input.aggregateId,
        event_type: input.eventType,
        payload: input.payload ?? {},
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  /** 未发布事件按发生时间升序（idx_outbox_unpublished 支持）。 */
  async listUnpublished(limit: number): Promise<OutboxEventRecord[]> {
    const rows = await this.db
      .selectFrom('outbox_events')
      .selectAll()
      .where('published_at', 'is', null)
      .orderBy('occurred_at')
      .limit(Math.min(Math.max(limit, 1), 200))
      .execute();
    return rows.map((row) => mapOutbox(row as unknown as OutboxRow));
  }

  async markPublished(id: string, at: Date): Promise<void> {
    await this.db
      .updateTable('outbox_events')
      .set({ published_at: at })
      .where('id', '=', id)
      .where('published_at', 'is', null)
      .execute();
  }

  async incrementAttempt(id: string): Promise<void> {
    await this.db
      .updateTable('outbox_events')
      .set({ attempt_count: (eb) => eb('attempt_count', '+', 1) })
      .where('id', '=', id)
      .execute();
  }

  async findLatest(aggregateType: string, aggregateId: string, eventType: string): Promise<OutboxEventRecord | null> {
    const row = await this.db
      .selectFrom('outbox_events')
      .selectAll()
      .where('aggregate_type', '=', aggregateType)
      .where('aggregate_id', '=', aggregateId)
      .where('event_type', '=', eventType)
      .orderBy('occurred_at', 'desc')
      .executeTakeFirst();
    return row ? mapOutbox(row as unknown as OutboxRow) : null;
  }
}
