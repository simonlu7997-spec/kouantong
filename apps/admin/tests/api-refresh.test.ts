/**
 * tests / 管理端 API 客户端 —— 审查 P3-2：401 过期时单飞静默刷新并重试一次。
 * 覆盖：并发 401 只刷新一次、重试携带新令牌、刷新令牌走 HttpOnly Cookie（credentials: include）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installStorage, uninstallStorage } from './storage-helper.ts';
import { clearSession, getAccessToken, saveSession } from '../src/lib/session.ts';
import type { SessionUser } from '../src/lib/session.ts';

const USER: SessionUser = {
  staffUserId: '11111111-1111-4111-8111-111111111111',
  username: 'operator',
  displayName: 'operator',
  role: 'operator',
  merchantId: null,
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data, meta: { requestId: 'req-test' } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function errorResponse(status: number): Response {
  return new Response(
    JSON.stringify({ error: { code: 'KTT_1001', message: 'expired', details: {}, requestId: 'req-test' } }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}

interface FetchCall {
  url: string;
  authorization: string | null;
  credentials: string | undefined;
}

describe('管理端 API 401 静默刷新（P3-2）', () => {
  let calls: FetchCall[];

  beforeEach(() => {
    installStorage();
    clearSession();
    saveSession({ accessToken: 'stale-token', expiresIn: 900, user: USER, savedAt: Date.now() });
    calls = [];
  });

  afterEach(() => {
    clearSession();
    uninstallStorage();
    vi.restoreAllMocks();
  });

  it('业务接口 401 触发单飞刷新并重试一次，使用新令牌成功', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const headers = init?.headers as Record<string, string> | undefined;
      calls.push({ url, authorization: headers?.Authorization ?? null, credentials: init?.credentials });
      if (url.endsWith('/staff/auth/refresh')) return jsonResponse({ accessToken: 'fresh-token', expiresIn: 900 });
      // 首次业务请求：过期 → 401；重试（携带新令牌）：200。
      if (headers?.Authorization === 'Bearer stale-token') return errorResponse(401);
      return jsonResponse({ ok: true });
    });
    Object.assign(globalThis, { fetch: fetchMock });

    const { apiFetch } = await import('../src/lib/api.ts');
    const result = await apiFetch<{ ok: boolean }>('/admin/merchants');

    expect(result).toEqual({ ok: true });
    expect(calls.filter((c) => c.url.endsWith('/staff/auth/refresh'))).toHaveLength(1);
    // 刷新请求凭 HttpOnly Cookie（credentials: include），前端不接触 refresh token 明文。
    const refresh = calls.find((c) => c.url.endsWith('/staff/auth/refresh'));
    expect(refresh?.credentials).toBe('include');
    expect(refresh?.authorization).toBeNull();
    // 重试携带刷新后的新令牌。
    const retried = calls.find((c) => c.url.endsWith('/admin/merchants') && c.authorization === 'Bearer fresh-token');
    expect(retried).toBeTruthy();
    expect(getAccessToken()).toBe('fresh-token');
  });

  it('并发 401 只发起一次刷新（单飞），两个请求都重试成功', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const headers = init?.headers as Record<string, string> | undefined;
      calls.push({ url, authorization: headers?.Authorization ?? null, credentials: init?.credentials });
      if (url.endsWith('/staff/auth/refresh')) return jsonResponse({ accessToken: 'fresh-token', expiresIn: 900 });
      if (headers?.Authorization === 'Bearer stale-token') return errorResponse(401);
      return jsonResponse({ ok: true });
    });
    Object.assign(globalThis, { fetch: fetchMock });

    const { apiFetch } = await import('../src/lib/api.ts');
    const [a, b] = await Promise.all([
      apiFetch<{ ok: boolean }>('/admin/merchants'),
      apiFetch<{ ok: boolean }>('/admin/orders'),
    ]);

    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(calls.filter((c) => c.url.endsWith('/staff/auth/refresh'))).toHaveLength(1);
  });

  it('刷新失败（无 Cookie）时抛出原始 401，不无限重试', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      calls.push({ url, authorization: (init?.headers as Record<string, string>)?.Authorization ?? null, credentials: init?.credentials });
      if (url.endsWith('/staff/auth/refresh')) return errorResponse(401);
      return errorResponse(401);
    });
    Object.assign(globalThis, { fetch: fetchMock });

    const { apiFetch, ApiError } = await import('../src/lib/api.ts');
    await expect(apiFetch('/admin/merchants')).rejects.toBeInstanceOf(ApiError);
    // 业务请求仅尝试一次 + 一次刷新（不做二次重试）。
    expect(calls.filter((c) => c.url.endsWith('/admin/merchants'))).toHaveLength(1);
    expect(calls.filter((c) => c.url.endsWith('/staff/auth/refresh'))).toHaveLength(1);
  });
});
