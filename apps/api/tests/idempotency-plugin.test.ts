/**
 * 幂等执行器（P0-4）：业务成功但回填失败时，绝不允许删除幂等键导致重复执行。
 */
import { describe, expect, it } from 'vitest';
import { runIdempotent } from '../src/plugins/idempotency.ts';

interface Row {
  scope: string;
  key: string;
  requestHash: string;
  responseStatus: number | null;
  responseBody: unknown;
  resourceId: string | null;
  expiresAt: Date;
  createdAt: Date;
}

class FakeRepo {
  readonly rows = new Map<string, Row>();
  readonly calls = { reserve: 0, complete: 0, remove: 0 };
  constructor(
    private readonly completeFailures = 0,
    private readonly alwaysFailComplete = false,
  ) {}

  private id(scope: string, key: string) {
    return scope + '|' + key;
  }

  async reserve(input: { scope: string; key: string; requestHash: string; expiresAt: Date }): Promise<boolean> {
    this.calls.reserve += 1;
    const id = this.id(input.scope, input.key);
    if (this.rows.has(id)) return false;
    this.rows.set(id, {
      scope: input.scope,
      key: input.key,
      requestHash: input.requestHash,
      responseStatus: null,
      responseBody: null,
      resourceId: null,
      expiresAt: input.expiresAt,
      createdAt: new Date(),
    });
    return true;
  }

  async find(scope: string, key: string): Promise<Row | null> {
    return this.rows.get(this.id(scope, key)) ?? null;
  }

  async complete(input: {
    scope: string;
    key: string;
    responseStatus: number;
    responseBody: unknown;
    resourceId: string | null;
  }): Promise<void> {
    this.calls.complete += 1;
    if (this.alwaysFailComplete) throw new Error('complete_failed');
    if (this.calls.complete <= this.completeFailures) throw new Error('complete_failed_once');
    const row = this.rows.get(this.id(input.scope, input.key));
    if (!row) return;
    row.responseStatus = input.responseStatus;
    row.responseBody = input.responseBody;
    row.resourceId = input.resourceId;
  }

  async remove(scope: string, key: string): Promise<void> {
    this.calls.remove += 1;
    this.rows.delete(this.id(scope, key));
  }
}

const request = { method: 'POST', url: '/api/v1/test', requestId: 'req-1' } as never;
const base = {
  scope: 'unitTest',
  key: 'idem-key-0123456789',
  request,
  body: { a: 1 },
};

describe('runIdempotent（P0-4）', () => {
  it('回填瞬时失败会重试，最终成功并保留幂等键', async () => {
    const repo = new FakeRepo(1);
    let executed = 0;

    const outcome = await runIdempotent({ ...base, repository: repo as never }, async () => {
      executed += 1;
      return { status: 200, body: { data: { id: 'x' } }, resourceId: 'res-1' };
    });

    expect(outcome.status).toBe(200);
    expect(outcome.replayed).toBe(false);
    expect(executed).toBe(1);
    expect(repo.calls.complete).toBe(2);
    expect(repo.rows.size).toBe(1);
    expect(repo.rows.get('unitTest|' + base.key)?.responseStatus).toBe(200);
  });

  it('回填持续失败：抛出可重试错误且**不删除**幂等键（避免业务被重复执行）', async () => {
    const repo = new FakeRepo(0, true);

    await expect(
      runIdempotent({ ...base, repository: repo as never }, async () => ({
        status: 200,
        body: { ok: true },
        resourceId: 'res-2',
      })),
    ).rejects.toMatchObject({ code: 'KTT_9000' });

    expect(repo.calls.remove).toBe(0);
    expect(repo.rows.size).toBe(1);
  });

  it('业务抛错时归还幂等键，允许客户端重试', async () => {
    const repo = new FakeRepo();

    await expect(
      runIdempotent({ ...base, repository: repo as never }, async () => {
        throw new Error('business_failed');
      }),
    ).rejects.toThrow('business_failed');

    expect(repo.calls.remove).toBe(1);
    expect(repo.rows.size).toBe(0);
  });

  it('同键第二次请求复用首次响应，不再执行业务', async () => {
    const repo = new FakeRepo();
    let executed = 0;
    const run = () =>
      runIdempotent({ ...base, repository: repo as never }, async () => {
        executed += 1;
        return { status: 201, body: { data: { id: 'created' } }, resourceId: 'res-3' };
      });

    await run();
    const replay = await run();

    expect(executed).toBe(1);
    expect(replay.replayed).toBe(true);
    expect(replay.status).toBe(201);
    expect(replay.resourceId).toBe('res-3');
  });
});
