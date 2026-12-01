/**
 * @ktt/admin / lib / driver-api —— 司机端 API 客户端。
 *
 * 与 lib/api.ts 的区别：使用**司机独立 Bearer 令牌**，且**不触发** /staff/auth/refresh 刷新链路
 * （司机没有刷新 Cookie）。401 时直接清空司机会话，由页面跳回司机登录。
 */
import { ApiError, API_BASE_URL } from './api.ts';
import { clearDriverSession, getDriverToken } from './driver-session.ts';

const BASE_PATH = '/api/v1';

interface ApiEnvelope<T> {
  data: T;
  meta: { requestId: string };
}

interface ApiErrorBody {
  error: { code: string; message: string; details: Record<string, unknown>; requestId: string };
}

export interface DriverRequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  headers?: Record<string, string>;
}

export async function driverFetch<T>(path: string, options: DriverRequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...(options.headers ?? {}) };
  const token = getDriverToken();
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
    // 司机令牌不可刷新：401 立即清空会话，交由页面跳转司机登录。
    if (response.status === 401) clearDriverSession();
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
