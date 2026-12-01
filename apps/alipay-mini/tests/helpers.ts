/**
 * 单测共享工具：内存宿主 + 极简假 API 路由（不触网、不依赖真实支付宝）。
 */
import { MemoryHost, type MemoryHostOptions, type MiniRequestInput, type MiniResponse } from '../miniprogram/services/host';

export function ok<T>(data: T): MiniResponse {
  return { status: 200, data: { data, meta: { requestId: 'req-1' } }, headers: {} };
}

export function fail(status: number, code: string, message = 'error'): MiniResponse {
  return {
    status,
    data: { error: { code, message, details: {}, requestId: 'req-1' } },
    headers: {},
  };
}

export interface CapturedRequest {
  path: string;
  method: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  data: unknown;
}

export interface FakeRouter {
  host: MemoryHost;
  requests: CapturedRequest[];
}

export function createRouter(
  handler: (captured: CapturedRequest) => MiniResponse | null | undefined,
  options: Omit<MemoryHostOptions, 'request'> = {},
): FakeRouter {
  const requests: CapturedRequest[] = [];
  const host = new MemoryHost({
    ...options,
    request: (input: MiniRequestInput) => {
      const url = new URL(input.url);
      const captured: CapturedRequest = {
        path: url.pathname,
        method: input.method,
        query: url.searchParams,
        headers: input.headers,
        data: input.data,
      };
      requests.push(captured);
      const response = handler(captured);
      if (!response) throw new Error('未匹配路由：' + input.method + ' ' + url.pathname);
      return Promise.resolve(response);
    },
  });
  return { host, requests };
}

export const TEST_BASE_URL = 'https://api.test';
export const VISITOR_ID = '11111111-1111-4111-8111-111111111111';
