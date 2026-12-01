/**
 * @ktt/admin / lib / amap —— 高德地图 JS API 2.0 动态按需加载（ARCH_SPEC §2.5 / §3 H5 地图 / Task 31）。
 *
 * 约束：
 *  - 仅在需要展示结果地图时动态注入官方 SDK；入口 index.html 不预置任何地图脚本。
 *  - 不新增 NPM SDK 包、不代理或缓存官方 SDK/瓦片、不申请用户地理位置。
 *  - Key/安全码缺失、超时或加载失败都落到可见降级（调用方展示三语文案）；
 *    加载有超时上限且结果缓存，不无限重试。
 */

export type AmapLoadStatus = 'ready' | 'missing_key' | 'timeout' | 'error';

/** 高德官方 JS API 2.0 端点（按需动态加载；不代理、不缓存）。 */
export const AMAP_SDK_URL = 'https://webapi.amap.com/maps?v=2.0';
export const DEFAULT_AMAP_TIMEOUT_MS = 8000;
const POLL_INTERVAL_MS = 50;

export interface AmapConfig {
  key?: string | undefined;
  securityJsCode?: string | undefined;
}

export interface AmapLoadOptions extends AmapConfig {
  timeoutMs?: number;
  /** 测试注入：注入 <script>。 */
  injectScript?: (url: string) => void;
  /** 测试注入：读取 SDK 是否就绪。 */
  readSdk?: () => boolean;
  /** 测试注入：等待（毫秒）。 */
  wait?: (ms: number) => Promise<void>;
  /** 测试注入：当前时间（毫秒）。 */
  now?: () => number;
  /** 测试注入：写入 window._AMapSecurityConfig。 */
  setSecurityConfig?: (securityJsCode: string) => void;
}

function normalize(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** SDK 地址（key 为唯一必需参数；安全码通过 window._AMapSecurityConfig 注入）。 */
export function buildAmapSdkUrl(key: string): string {
  return AMAP_SDK_URL + '&key=' + encodeURIComponent(key);
}

/** 从构建期环境读取 Key/安全码；缺失或空串一律视为未配置（样例文件不得写入真实值）。 */
export function readAmapConfig(env: Record<string, unknown>): AmapConfig {
  return {
    key: normalize(env.VITE_AMAP_JS_KEY),
    securityJsCode: normalize(env.VITE_AMAP_SECURITY_JS_CODE),
  };
}

/** 读取当前构建环境（Vite import.meta.env）；非构建环境返回空配置。 */
export function amapConfigFromBuildEnv(): AmapConfig {
  const env = (import.meta as unknown as { env?: Record<string, unknown> }).env;
  if (!env || typeof env !== 'object') return {};
  return readAmapConfig(env);
}

function defaultReadSdk(): boolean {
  const scope = globalThis as { AMap?: { Map?: unknown } };
  return typeof scope.AMap?.Map === 'function';
}

function defaultInjectScript(url: string): void {
  const script = document.createElement('script');
  script.src = url;
  script.async = true;
  script.defer = true;
  script.dataset.kttAmap = '1';
  document.head.appendChild(script);
}

function defaultSetSecurityConfig(securityJsCode: string): void {
  const scope = globalThis as { _AMapSecurityConfig?: Record<string, unknown> };
  scope._AMapSecurityConfig = { ...(scope._AMapSecurityConfig ?? {}), securityJsCode };
}

const defaultWait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let cachedStatus: AmapLoadStatus | null = null;
let pendingLoad: Promise<AmapLoadStatus> | null = null;

/** 重置加载缓存（仅测试使用）。 */
export function resetAmapLoaderForTests(): void {
  cachedStatus = null;
  pendingLoad = null;
}

export function isAmapReady(): boolean {
  return defaultReadSdk();
}

/**
 * 按需加载高德 JS API 2.0。
 *  - 无 Key → 直接返回 'missing_key'，**不发起任何网络请求**；
 *  - 超时上限后返回 'timeout' 并缓存结果，不重试。
 */
export async function loadAmapSdk(options: AmapLoadOptions = {}): Promise<AmapLoadStatus> {
  const key = normalize(options.key);
  const readSdk = options.readSdk ?? defaultReadSdk;
  if (key === undefined) return 'missing_key';
  if (readSdk()) return 'ready';
  if (cachedStatus !== null) return cachedStatus;
  if (pendingLoad !== null) return pendingLoad;

  pendingLoad = (async (): Promise<AmapLoadStatus> => {
    const timeoutMs = options.timeoutMs ?? DEFAULT_AMAP_TIMEOUT_MS;
    const now = options.now ?? ((): number => Date.now());
    const wait = options.wait ?? defaultWait;
    const inject = options.injectScript ?? defaultInjectScript;
    const setSecurity = options.setSecurityConfig ?? defaultSetSecurityConfig;
    if (options.securityJsCode !== undefined) setSecurity(options.securityJsCode);
    try {
      inject(buildAmapSdkUrl(key));
    } catch {
      cachedStatus = 'error';
      return 'error';
    }
    const started = now();
    for (;;) {
      if (readSdk()) {
        cachedStatus = 'ready';
        return 'ready';
      }
      if (now() - started >= timeoutMs) {
        cachedStatus = 'timeout';
        return 'timeout';
      }
      await wait(POLL_INTERVAL_MS);
    }
  })();

  try {
    return await pendingLoad;
  } finally {
    pendingLoad = null;
  }
}
