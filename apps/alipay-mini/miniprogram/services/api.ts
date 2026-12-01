/**
 * @ktt/alipay-mini / services / api —— §7.1 统一信封客户端（基于 my.request，全部走 /api/v1）
 *
 * 成功：{ data, meta:{ requestId } }；错误：{ error:{ code, message, details, requestId } }。
 * 认证：携带 /sessions/alipay 下发的访客 Access Token（Authorization: Bearer）。
 */
import { API_BASE_PATH, REQUEST_TIMEOUT_MS } from '../config';
import type { HttpMethod, MiniHost } from './host';

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown>;
  readonly requestId: string;

  constructor(
    code: string,
    message: string,
    status: number,
    details: Record<string, unknown> = {},
    requestId = '',
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
    this.requestId = requestId;
  }

  /** 网络层失败（未拿到 HTTP 响应）。 */
  get isNetworkError(): boolean {
    return this.status === 0 || this.code === 'NETWORK';
  }
}

export type QueryValue = string | number | boolean | null | undefined;

export interface ApiRequestOptions {
  query?: Record<string, QueryValue>;
  body?: unknown;
  idempotencyKey?: string;
  path: string;
  method: HttpMethod;
}

export interface ApiClient {
  readonly baseUrl: string;
  get<T>(path: string, query?: Record<string, QueryValue>): Promise<T>;
  post<T>(path: string, body?: unknown, options?: { idempotencyKey?: string }): Promise<T>;
  patch<T>(path: string, body?: unknown, options?: { idempotencyKey?: string }): Promise<T>;
  request<T>(options: ApiRequestOptions): Promise<T>;
}

function encodeQuery(query?: Record<string, QueryValue>): string {
  if (!query) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)));
  }
  return parts.length > 0 ? '?' + parts.join('&') : '';
}

function parseBody(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  if (raw.length === 0) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

interface Envelope {
  data?: unknown;
  meta?: { requestId?: string };
}

interface ErrorEnvelope {
  error?: { code?: string; message?: string; details?: Record<string, unknown>; requestId?: string };
}

export interface ApiClientDeps {
  host: MiniHost;
  baseUrl: string;
  getAccessToken?: () => string | null;
  timeoutMs?: number;
}

export function createApiClient(deps: ApiClientDeps): ApiClient {
  const baseUrl = deps.baseUrl.replace(/\/+$/, '');
  const timeoutMs = deps.timeoutMs ?? REQUEST_TIMEOUT_MS;

  async function request<T>(options: ApiRequestOptions): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    const token = deps.getAccessToken?.() ?? null;
    if (token) headers.authorization = 'Bearer ' + token;
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

    const url = baseUrl + API_BASE_PATH + options.path + encodeQuery(options.query);
    let response;
    try {
      response = await deps.host.request({
        url,
        method: options.method,
        headers,
        timeoutMs,
        ...(options.body !== undefined ? { data: options.body } : {}),
      });
    } catch (error) {
      throw new ApiError('NETWORK', error instanceof Error ? error.message : 'network_error', 0);
    }

    const parsed = parseBody(response.data);
    if (response.status < 200 || response.status >= 300) {
      const errorBody = parsed as ErrorEnvelope | null;
      const error = errorBody?.error;
      throw new ApiError(
        error?.code ?? 'KTT_9000',
        error?.message ?? 'request_failed',
        response.status,
        error?.details ?? {},
        error?.requestId ?? '',
      );
    }
    const envelope = parsed as Envelope | null;
    if (!envelope || envelope.data === undefined) {
      throw new ApiError('KTT_9000', '响应缺少 data 信封', response.status);
    }
    return envelope.data as T;
  }

  return {
    baseUrl,
    request,
    get<T>(path: string, query?: Record<string, QueryValue>) {
      return request<T>({ path, method: 'GET', ...(query ? { query } : {}) });
    },
    post<T>(path: string, body?: unknown, options?: { idempotencyKey?: string }) {
      return request<T>({
        path,
        method: 'POST',
        ...(body !== undefined ? { body } : {}),
        ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
      });
    },
    patch<T>(path: string, body?: unknown, options?: { idempotencyKey?: string }) {
      return request<T>({
        path,
        method: 'PATCH',
        ...(body !== undefined ? { body } : {}),
        ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
      });
    },
  };
}

/** 生成满足 §7.1（长度 16–128）的幂等键。 */
export function newIdempotencyKey(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  const random = Math.random().toString(16).slice(2, 14);
  return 'ktt-' + Date.now().toString(16) + '-' + random;
}
