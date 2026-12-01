/**
 * 管理端 API 客户端（ARCH_SPEC §7.1 统一信封 + Bearer Access Token）。
 * 默认走同源相对路径，可由 VITE_API_BASE_URL 覆盖；写接口自动生成 Idempotency-Key。
 */
import { clearSession, getAccessToken, updateAccessToken } from './session.ts';

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
const BASE_PATH = '/api/v1';

export interface ApiEnvelope<T> {
  data: T;
  meta: { requestId: string };
}

export interface ApiErrorBody {
  error: { code: string; message: string; details: Record<string, unknown>; requestId: string };
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, status: number, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
}

/**
 * 单飞刷新访问令牌（ARCH_SPEC §7.4）：并发 401 只发起一次 /staff/auth/refresh。
 * 刷新令牌经 HttpOnly Cookie 携带，前端不接触明文。
 */
let refreshInFlight: Promise<boolean> | null = null;

async function performRefresh(): Promise<boolean> {
  try {
    const response = await fetch(API_BASE_URL + BASE_PATH + '/staff/auth/refresh', {
      method: 'POST',
      headers: { Accept: 'application/json' },
      credentials: 'include',
    });
    if (!response.ok) return false;
    const parsed = (await response.json().catch(() => null)) as ApiEnvelope<{
      accessToken: string;
      expiresIn: number;
    }> | null;
    const data = parsed?.data;
    if (!data || typeof data.accessToken !== 'string') return false;
    updateAccessToken(data.accessToken, data.expiresIn ?? 900);
    return true;
  } catch {
    return false;
  }
}

export function refreshAccessToken(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = performRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>(path, options, true);
}

async function request<T>(path: string, options: RequestOptions, allowRetry: boolean): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...(options.headers ?? {}) };
  const token = getAccessToken();
  if (token) headers.Authorization = 'Bearer ' + token;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  let response: Response;
  try {
    response = await fetch(API_BASE_URL + BASE_PATH + path, {
      method: options.method ?? 'GET',
      headers,
      credentials: 'include',
      ...(body !== undefined ? { body } : {}),
    });
  } catch {
    throw new ApiError('NETWORK', 'network_error', 0);
  }
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    // 访问令牌过期（15 分钟）：单飞刷新后重试一次；仅限业务接口，认证接口自身不触发刷新以免循环。
    if (allowRetry && response.status === 401 && !path.startsWith('/staff/auth/')) {
      if (await refreshAccessToken()) return request<T>(path, options, false);
      clearSession();
    }
    const error = (parsed as ApiErrorBody | null)?.error;
    throw new ApiError(
      error?.code ?? 'KTT_9000',
      error?.message ?? 'request_failed',
      response.status,
      error?.details ?? {},
    );
  }
  return (parsed as ApiEnvelope<T> | null)?.data as T;
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'ktt-' + String(Date.now()) + '-' + Math.random().toString(16).slice(2, 14);
}

/** 写接口统一注入 Idempotency-Key（长度满足 §7.1 的 16–128）。 */
export function withIdempotency(headers: Record<string, string> = {}): Record<string, string> {
  return { ...headers, 'Idempotency-Key': newIdempotencyKey() };
}
