/**
 * @ktt/api / plugins/idempotency —— 幂等键执行器（ARCH_SPEC §7.1 / §10.5）
 * 先抢占 (scope, key) 再执行业务：同键并发只有一个请求真正执行，其余等待并复用原响应。
 * 同键不同请求体返回 KTT_1004。
 *
 * P2-11：并发等待窗口按接口可配置（不再写死 1 秒）；等待期采用指数退避 + 抖动，
 * 首个请求仍在处理时明确映射为 202 + Retry-After（而不是误报 409 冲突）。
 */
import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { IDEMPOTENCY_HEADER, KttError } from '@ktt/contracts';
import type { KyselyIdempotencyRepository, IdempotencyRecord } from '@ktt/db';

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
/** 默认并发等待窗口（毫秒）：等首个同键请求完成后再复用结果（P2-11）。 */
export const IDEMPOTENCY_WAIT_DEFAULT_MS = 30_000;
/** 慢外部调用（支付/供应商下单）使用的更大窗口（P2-11）。 */
export const IDEMPOTENCY_WAIT_SLOW_MS = 60_000;
const WAIT_MIN_INTERVAL_MS = 20;
const WAIT_MAX_INTERVAL_MS = 500;
/** 首个请求仍在处理时，建议客户端重试前的等待秒数（202 + Retry-After）。 */
const PENDING_RETRY_AFTER_SECONDS = 1;

export function requestHashOf(request: FastifyRequest, body: unknown): string {
  return createHash('sha256')
    .update(request.method + ' ' + request.url + ' ' + JSON.stringify(body ?? {}))
    .digest('hex');
}

export interface IdempotentOutcome {
  status: number;
  body: unknown;
  resourceId: string | null;
  replayed: boolean;
  /** 202 in-progress 时建议的 Retry-After 秒数（P2-11）。 */
  retryAfterSeconds?: number;
}

/** 统一的幂等结果回写：in-progress 时附带 Retry-After，避免各路由遗漏（P2-11）。 */
export function sendIdempotentOutcome(reply: FastifyReply, outcome: IdempotentOutcome): FastifyReply {
  if (outcome.retryAfterSeconds !== undefined) {
    reply.header('Retry-After', String(outcome.retryAfterSeconds));
  }
  return reply.status(outcome.status).send(outcome.body);
}

export async function runIdempotent(
  input: {
    repository: KyselyIdempotencyRepository;
    scope: string;
    key: string | undefined;
    request: FastifyRequest;
    body: unknown;
    ttlMs?: number;
    /** 并发等待窗口（毫秒）。默认 IDEMPOTENCY_WAIT_DEFAULT_MS；慢外部调用可传更大值。 */
    waitMs?: number;
  },
  handler: () => Promise<{ status: number; body: unknown; resourceId?: string | null }>,
): Promise<IdempotentOutcome> {
  const key = input.key;
  if (!key) throw new KttError('KTT_1000', '缺少 ' + IDEMPOTENCY_HEADER + ' 请求头');
  if (key.length < 16 || key.length > 128) {
    throw new KttError('KTT_1000', IDEMPOTENCY_HEADER + ' 长度必须为 16–128', { length: key.length });
  }
  const hash = requestHashOf(input.request, input.body);
  const ttl = input.ttlMs ?? IDEMPOTENCY_TTL_MS;
  const waitMs = input.waitMs ?? IDEMPOTENCY_WAIT_DEFAULT_MS;

  const reserved = await input.repository.reserve({
    scope: input.scope,
    key,
    requestHash: hash,
    expiresAt: new Date(Date.now() + ttl),
  });
  if (!reserved) {
    const existing = await waitForCompletion(input.repository, input.scope, key, hash, waitMs);
    if (existing) {
      return {
        status: existing.responseStatus ?? 200,
        body: existing.responseBody,
        resourceId: existing.resourceId,
        replayed: true,
      };
    }
    // 首个同键请求仍在处理：明确映射为 202 + Retry-After，而不是误报 409 冲突（P2-11）。
    return {
      status: 202,
      body: {
        data: { status: 'pending', retryAfterSeconds: PENDING_RETRY_AFTER_SECONDS },
        meta: { requestId: input.request.requestId },
      },
      resourceId: null,
      replayed: false,
      retryAfterSeconds: PENDING_RETRY_AFTER_SECONDS,
    };
  }

  let result: { status: number; body: unknown; resourceId?: string | null };
  try {
    result = await handler();
  } catch (error) {
    // 业务失败：服务层写入均在事务内，可安全归还幂等键允许重试。
    await input.repository.remove(input.scope, key);
    throw error;
  }

  // P0-4：业务已成功，此时**绝不能**删除幂等键——否则客户端重试会再次执行业务。
  // 回填响应采用有限重试；仍失败则保留占用行并返回可重试错误，
  // 由后续同键请求在等待窗口内读到 pending（202）而不是重复执行。
  const completed = await completeWithRetry(input.repository, {
    scope: input.scope,
    key,
    responseStatus: result.status,
    responseBody: result.body,
    resourceId: result.resourceId ?? null,
  });
  if (!completed) {
    throw new KttError('KTT_9000', '幂等结果回填失败，请稍后用同一幂等键重试', { retryable: true });
  }
  return { status: result.status, body: result.body, resourceId: result.resourceId ?? null, replayed: false };
}

/** 回填重试：业务已提交，写失败必须重试而不是放弃（P0-4）。 */
const COMPLETE_RETRY_DELAYS_MS = [25, 100, 300];

async function completeWithRetry(
  repository: KyselyIdempotencyRepository,
  input: {
    scope: string;
    key: string;
    responseStatus: number;
    responseBody: unknown;
    resourceId: string | null;
  },
): Promise<boolean> {
  for (let attempt = 0; attempt <= COMPLETE_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await repository.complete(input);
      return true;
    } catch {
      const delay = COMPLETE_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) return false;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return false;
}

/**
 * 等待首个同键请求完成：指数退避 + 抖动直到 deadline；
 * - 期间发现同键不同请求体 → KTT_1004 冲突（立即抛出）；
 * - 首个请求失败并释放键（记录消失）→ 提前返回 null（交回客户端重试）；
 * - 超时仍未完成 → 返回 null，由调用方映射 202。
 */
async function waitForCompletion(
  repository: KyselyIdempotencyRepository,
  scope: string,
  key: string,
  hash: string,
  waitMs: number,
): Promise<IdempotencyRecord | null> {
  const deadline = Date.now() + Math.max(0, waitMs);
  let interval = WAIT_MIN_INTERVAL_MS;
  let sawRecord = false;
  for (;;) {
    const record = await repository.find(scope, key);
    if (record) {
      sawRecord = true;
      if (record.requestHash !== hash) {
        throw new KttError('KTT_1004', '幂等键冲突：同一幂等键对应了不同的请求体');
      }
      if (record.responseStatus !== null) return record;
    } else if (sawRecord) {
      // 首个请求失败并释放了键：不再空等，交回客户端重试。
      return null;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    const jitter = Math.floor(Math.random() * interval * 0.25);
    await new Promise((resolve) => setTimeout(resolve, Math.min(interval, remaining) + jitter));
    interval = Math.min(interval * 2, WAIT_MAX_INTERVAL_MS);
  }
}
