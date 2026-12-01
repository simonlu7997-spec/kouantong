/**
 * @ktt/alipay-mini / services / host —— 宿主能力抽象（my.request / my.getAuthCode / my.tradePay …）
 *
 * 页面与服务只依赖 MiniHost 接口，绝不直接触碰全局 my：
 *  - 生产：createMiniHost() 包装真实 my；
 *  - 单测/离线联调：MemoryHost（可注入请求结果、授权码、支付结果），业务逻辑可完全离线验证。
 */
import { REQUEST_TIMEOUT_MS } from '../config';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface MiniRequestInput {
  url: string;
  method: HttpMethod;
  headers: Record<string, string>;
  data?: unknown;
  timeoutMs: number;
}

export interface MiniResponse {
  status: number;
  data: unknown;
  headers: Record<string, string>;
}

export interface TradePayInput {
  /** 支付宝订单串（交易创建 / 授权支付）。 */
  orderStr?: string;
  /** 已创建的支付宝交易号。 */
  tradeNo?: string;
}

/**
 * my.tradePay 归一化结果。resultCode 语义（支付宝开放平台）：
 *  9000 成功；8000 正在处理；6001 用户中途取消；4000 失败/未处理。
 */
export interface TradePayOutcome {
  resultCode: string;
  memo?: string;
  tradeNo?: string;
  raw?: Record<string, unknown>;
}

export interface MiniHost {
  request(input: MiniRequestInput): Promise<MiniResponse>;
  /** 返回支付宝授权码（authCode），供 POST /sessions/alipay 换取会话。 */
  getAuthCode(scopes: string | string[]): Promise<string>;
  tradePay(input: TradePayInput): Promise<TradePayOutcome>;
  getStorage<T>(key: string): T | null;
  setStorage(key: string, value: unknown): void;
  removeStorage(key: string): void;
  navigateTo(url: string): void;
  redirectTo(url: string): void;
  showToast(input: { content: string; type?: 'success' | 'fail' | 'none' }): void;
  getEnvVersion(): string;
}

/* ── 真实 my 宿主 ─────────────────────────────────────────────────────────── */

interface MyRequestResult {
  status?: number;
  data?: unknown;
  headers?: Record<string, string>;
}

interface MyApiBridge {
  request(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    data?: unknown;
    timeout?: number;
    dataType?: string;
    success?: (res: MyRequestResult) => void;
    fail?: (err: { errorMessage?: string; error?: number }) => void;
  }): void;
  getAuthCode(options: {
    scopes?: string | string[];
    success?: (res: { authCode?: string }) => void;
    fail?: (err: { errorMessage?: string }) => void;
  }): void;
  tradePay(options: {
    orderStr?: string;
    tradeNO?: string;
    success?: (res: Record<string, unknown>) => void;
    fail?: (err: { errorMessage?: string }) => void;
  }): void;
  getStorageSync(key: string): unknown;
  setStorageSync(key: string, value: unknown): void;
  removeStorageSync(key: string): void;
  navigateTo(options: { url: string }): void;
  redirectTo(options: { url: string }): void;
  showToast(options: { content: string; type?: string }): void;
  getSystemInfoSync?(): { envVersion?: string };
}

function readMy(): MyApiBridge | undefined {
  return (globalThis as { my?: MyApiBridge }).my;
}

class MyHost implements MiniHost {
  private readonly api: MyApiBridge;

  constructor(api: MyApiBridge) {
    this.api = api;
  }

  request(input: MiniRequestInput): Promise<MiniResponse> {
    return new Promise<MiniResponse>((resolve, reject) => {
      this.api.request({
        url: input.url,
        method: input.method,
        headers: input.headers,
        timeout: input.timeoutMs,
        dataType: 'json',
        ...(input.data !== undefined ? { data: input.data } : {}),
        success: (res) => {
          resolve({
            status: typeof res.status === 'number' ? res.status : 0,
            data: res.data,
            headers: res.headers ?? {},
          });
        },
        fail: (err) => reject(new Error(err.errorMessage ?? 'my.request failed')),
      });
    });
  }

  getAuthCode(scopes: string | string[]): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.api.getAuthCode({
        scopes,
        success: (res) => {
          if (res.authCode) resolve(res.authCode);
          else reject(new Error('my.getAuthCode 未返回 authCode'));
        },
        fail: (err) => reject(new Error(err.errorMessage ?? 'my.getAuthCode failed')),
      });
    });
  }

  tradePay(input: TradePayInput): Promise<TradePayOutcome> {
    return new Promise<TradePayOutcome>((resolve, reject) => {
      this.api.tradePay({
        ...(input.orderStr !== undefined ? { orderStr: input.orderStr } : {}),
        ...(input.tradeNo !== undefined ? { tradeNO: input.tradeNo } : {}),
        success: (res) => {
          resolve({
            resultCode: String(res.resultCode ?? '4000'),
            ...(res.memo !== undefined ? { memo: String(res.memo) } : {}),
            ...(res.tradeNO !== undefined ? { tradeNo: String(res.tradeNO) } : {}),
            raw: res,
          });
        },
        fail: (err) => reject(new Error(err.errorMessage ?? 'my.tradePay failed')),
      });
    });
  }

  getStorage<T>(key: string): T | null {
    const value = this.api.getStorageSync(key);
    return value === undefined || value === null || value === '' ? null : (value as T);
  }

  setStorage(key: string, value: unknown): void {
    this.api.setStorageSync(key, value);
  }

  removeStorage(key: string): void {
    this.api.removeStorageSync(key);
  }

  navigateTo(url: string): void {
    this.api.navigateTo({ url });
  }

  redirectTo(url: string): void {
    this.api.redirectTo({ url });
  }

  showToast(input: { content: string; type?: 'success' | 'fail' | 'none' }): void {
    this.api.showToast({ content: input.content, type: input.type ?? 'none' });
  }

  getEnvVersion(): string {
    const info = this.api.getSystemInfoSync?.();
    return info?.envVersion ?? 'release';
  }
}

/** 返回包装真实 my 的宿主；不在小程序容器内（如 node 单测）时返回 null。 */
export function createMiniHost(): MiniHost | null {
  const api = readMy();
  return api ? new MyHost(api) : null;
}

/* ── 内存宿主（单测 / 离线联调）───────────────────────────────────────────── */

export interface MemoryHostOptions {
  authCode?: string;
  authCodeError?: Error;
  tradePayOutcome?: TradePayOutcome;
  tradePayError?: Error;
  envVersion?: string;
  /** 请求实现；未提供时 request() 抛错（提醒测试需显式注入）。 */
  request?: (input: MiniRequestInput) => Promise<MiniResponse>;
}

export class MemoryHost implements MiniHost {
  readonly requests: MiniRequestInput[] = [];
  readonly navigations: string[] = [];
  readonly redirects: string[] = [];
  readonly toasts: string[] = [];
  readonly tradePayCalls: TradePayInput[] = [];
  private readonly storage = new Map<string, unknown>();
  private readonly options: MemoryHostOptions;

  constructor(options: MemoryHostOptions = {}) {
    this.options = options;
  }

  async request(input: MiniRequestInput): Promise<MiniResponse> {
    this.requests.push(input);
    if (!this.options.request) {
      throw new Error('MemoryHost.request 未注入实现');
    }
    return this.options.request(input);
  }

  async getAuthCode(): Promise<string> {
    if (this.options.authCodeError) throw this.options.authCodeError;
    return this.options.authCode ?? 'memory-auth-code';
  }

  async tradePay(input: TradePayInput): Promise<TradePayOutcome> {
    this.tradePayCalls.push(input);
    if (this.options.tradePayError) throw this.options.tradePayError;
    return this.options.tradePayOutcome ?? { resultCode: '8000', memo: 'stub_processing' };
  }

  getStorage<T>(key: string): T | null {
    const value = this.storage.get(key);
    return value === undefined ? null : (value as T);
  }

  setStorage(key: string, value: unknown): void {
    this.storage.set(key, value);
  }

  removeStorage(key: string): void {
    this.storage.delete(key);
  }

  navigateTo(url: string): void {
    this.navigations.push(url);
  }

  redirectTo(url: string): void {
    this.redirects.push(url);
  }

  showToast(input: { content: string; type?: 'success' | 'fail' | 'none' }): void {
    this.toasts.push(input.content);
  }

  getEnvVersion(): string {
    return this.options.envVersion ?? 'develop';
  }
}

/** 解析可用宿主：显式传入 > 真实 my > 抛错。 */
export function resolveHost(host?: MiniHost): MiniHost {
  if (host) return host;
  const real = createMiniHost();
  if (!real) throw new Error('未找到小程序宿主（my 未注入）');
  return real;
}

export { REQUEST_TIMEOUT_MS };
