/**
 * P2-11：幂等并发等待窗口必须按接口可配置（不再硬编码 1s），
 * 首个请求仍在处理时映射为 202 + Retry-After，而不是误报 409 冲突。
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import type { IdempotencyRecord, KyselyIdempotencyRepository } from '@ktt/db';

import {
  IDEMPOTENCY_WAIT_DEFAULT_MS,
  requestHashOf,
  runIdempotent,
  sendIdempotentOutcome,
} from '../src/plugins/idempotency.ts';

const REQUEST = {
  method: 'POST',
  url: '/api/v1/things',
  requestId: '00000000-0000-4000-8000-000000000000',
} as unknown as FastifyRequest;
const BODY = { value: 1 };
const KEY = 'idempotency-key-0123456789';
const HASH = requestHashOf(REQUEST, BODY);

class FakeIdempotencyRepo {
  record: IdempotencyRecord | null = null;

  seed(overrides: Partial<IdempotencyRecord> = {}): void {
    this.record = {
      scope: 'test',
      key: KEY,
      requestHash: HASH,
      responseStatus: null,
      responseBody: null,
      resourceId: null,
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
      ...overrides,
    };
  }

  async reserve(input: { scope: string; key: string; requestHash: string; expiresAt: Date }): Promise<boolean> {
    if (this.record) return false;
    this.record = {
      scope: input.scope,
      key: input.key,
      requestHash: input.requestHash,
      responseStatus: null,
      responseBody: null,
      resourceId: null,
      expiresAt: input.expiresAt,
      createdAt: new Date(),
    };
    return true;
  }

  async find(): Promise<IdempotencyRecord | null> {
    return this.record;
  }

  async complete(input: { responseStatus: number; responseBody: unknown; resourceId: string | null }): Promise<void> {
    if (this.record) {
      this.record = { ...this.record, responseStatus: input.responseStatus, responseBody: input.responseBody, resourceId: input.resourceId };
    }
  }

  async remove(): Promise<void> {
    this.record = null;
  }
}

function asRepository(fake: FakeIdempotencyRepo): KyselyIdempotencyRepository {
  return fake as unknown as KyselyIdempotencyRepository;
}

describe('runIdempotent 并发等待窗口（P2-11）', () => {
  it('等待首个同键请求完成后复用其结果（replayed）', async () => {
    const repo = new FakeIdempotencyRepo();
    repo.seed();
    // 60ms 后首个请求完成。
    setTimeout(() => {
      if (repo.record) repo.record = { ...repo.record, responseStatus: 200, responseBody: { ok: true }, resourceId: 'r1' };
    }, 60);

    const outcome = await runIdempotent(
      { repository: asRepository(repo), scope: 'test', key: KEY, request: REQUEST, body: BODY, waitMs: 2000 },
      async () => ({ status: 500, body: {} }),
    );
    expect(outcome.replayed).toBe(true);
    expect(outcome.status).toBe(200);
    expect(outcome.body).toEqual({ ok: true });
    expect(outcome.resourceId).toBe('r1');
  });

  it('首个请求超时仍未完成 → 202 + Retry-After，而不是 409', async () => {
    const repo = new FakeIdempotencyRepo();
    repo.seed();
    const startedAt = Date.now();
    const outcome = await runIdempotent(
      { repository: asRepository(repo), scope: 'test', key: KEY, request: REQUEST, body: BODY, waitMs: 120 },
      async () => ({ status: 500, body: {} }),
    );
    const elapsed = Date.now() - startedAt;
    expect(outcome.status).toBe(202);
    expect(outcome.replayed).toBe(false);
    expect(outcome.retryAfterSeconds).toBeGreaterThan(0);
    expect((outcome.body as { data: { status: string } }).data.status).toBe('pending');
    // 窗口按传入 waitMs 生效，而不是写死的 ~1s。
    expect(elapsed).toBeLessThan(900);
  });

  it('同键不同请求体 → KTT_1004 冲突', async () => {
    const repo = new FakeIdempotencyRepo();
    repo.seed({ requestHash: 'different-hash' });
    await expect(
      runIdempotent(
        { repository: asRepository(repo), scope: 'test', key: KEY, request: REQUEST, body: BODY, waitMs: 200 },
        async () => ({ status: 200, body: {} }),
      ),
    ).rejects.toMatchObject({ code: 'KTT_1004' });
  });

  it('默认窗口为 30s（可配置常量）', () => {
    expect(IDEMPOTENCY_WAIT_DEFAULT_MS).toBe(30_000);
  });
});

describe('sendIdempotentOutcome（P2-11）', () => {
  it('202 时写入 Retry-After 头并按状态码发送', () => {
    const captured: { status?: number; headers: Record<string, string>; body?: unknown } = { headers: {} };
    const reply = {
      header(name: string, value: string) {
        captured.headers[name] = value;
        return reply;
      },
      status(code: number) {
        captured.status = code;
        return reply;
      },
      send(body: unknown) {
        captured.body = body;
        return reply;
      },
    } as unknown as FastifyReply;

    const body = { data: { status: 'pending' } };
    sendIdempotentOutcome(reply, { status: 202, body, resourceId: null, replayed: false, retryAfterSeconds: 3 });
    expect(captured.status).toBe(202);
    expect(captured.headers['Retry-After']).toBe('3');
    expect(captured.body).toBe(body);
  });

  it('非 pending 结果不写 Retry-After', () => {
    const captured: { status?: number; headers: Record<string, string> } = { headers: {} };
    const reply = {
      header(name: string, value: string) {
        captured.headers[name] = value;
        return reply;
      },
      status(code: number) {
        captured.status = code;
        return reply;
      },
      send() {
        return reply;
      },
    } as unknown as FastifyReply;

    sendIdempotentOutcome(reply, { status: 200, body: {}, resourceId: 'x', replayed: true });
    expect(captured.status).toBe(200);
    expect(captured.headers['Retry-After']).toBeUndefined();
  });
});
