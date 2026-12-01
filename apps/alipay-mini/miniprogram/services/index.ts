/**
 * @ktt/alipay-mini / services —— 用例装配（页面只依赖本模块导出的服务）
 */
import { normalizeLocale, type Locale } from '@ktt/i18n';
import { DEFAULT_API_BASE_URL, TRADE_PAY_MODE, type TradePayMode } from '../config';
import { createApiClient, type ApiClient } from './api';
import { AuthService } from './auth';
import type { MiniHost, TradePayOutcome } from './host';
import { resolveHost } from './host';
import { OrderService } from './orders';
import { createTradePayPort, PaymentService, type TradePayPort } from './payment';
import { SessionStore } from './storage';

export interface ServiceOptions {
  host?: MiniHost;
  baseUrl?: string;
  tradePayMode?: TradePayMode;
  /** 仅 stub 模式：注入桩结果，便于离线联调/演示。 */
  stubTradePayOutcome?: TradePayOutcome;
  now?: () => Date;
}

/** App 实例形状：页面通过 getApp<KttApp>().services 访问服务。 */
export interface KttApp {
  services: MiniServices;
}

export interface MiniServices {
  host: MiniHost;
  api: ApiClient;
  store: SessionStore;
  auth: AuthService;
  orders: OrderService;
  tradePay: TradePayPort;
  payments: PaymentService;
}

export function createServices(options: ServiceOptions = {}): MiniServices {
  const host = resolveHost(options.host);
  const store = new SessionStore({ host, ...(options.now ? { now: options.now } : {}) });
  const api = createApiClient({
    host,
    baseUrl: options.baseUrl ?? DEFAULT_API_BASE_URL,
    getAccessToken: () => store.getAccessToken(),
  });
  const auth = new AuthService({ host, api, store });
  const orders = new OrderService({ api });
  const mode = options.tradePayMode ?? TRADE_PAY_MODE;
  const tradePay =
    mode === 'stub' && options.stubTradePayOutcome
      ? createStubWithOutcome(host, options)
      : createTradePayPort({ mode, host });
  const payments = new PaymentService({ orders, tradePay });
  return { host, api, store, auth, orders, tradePay, payments };
}

function createStubWithOutcome(host: MiniHost, options: ServiceOptions): TradePayPort {
  // 复用工厂的 stub，但允许注入自定义桩结果。
  const port = createTradePayPort({ mode: 'stub', host });
  const overridden = options.stubTradePayOutcome;
  if (!overridden) return port;
  return {
    mode: 'stub',
    tradePay(input) {
      void port.tradePay(input);
      return Promise.resolve(overridden);
    },
  };
}

export function resolveLocale(value: unknown): Locale {
  return normalizeLocale(value);
}

export { ApiError } from './api';
export type { ApiClient } from './api';
export type { MiniHost } from './host';
export { MemoryHost } from './host';
export { AuthError, type AlipaySessionData } from './auth';
export type { SessionStore, VisitorSession } from './storage';
export { OrderService, type HotelChoice, type HotelOrder, type MyOrderItem } from './orders';
export { PaymentService, StubTradePayPort, MyTradePayPort, createTradePayPort, TRADE_PAY_RESULT } from './payment';
export type { PayOutcome, PayResult, TradePayPort } from './payment';
