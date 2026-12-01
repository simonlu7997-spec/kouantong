/**
 * @ktt/alipay-mini / config —— 小程序常量与运行开关
 * 选型：原生支付宝小程序 TypeScript（ARCH_SPEC §3），不用 Taro/uni-app。
 */
import type { Locale } from '@ktt/i18n';

export const MINI_APP_NAME = 'kouantong-alipay-mini' as const;

export const SUPPORTED_LOCALES: readonly Locale[] = ['zh-CN', 'ru-RU', 'kk-KZ'];
export const DEFAULT_LOCALE: Locale = 'zh-CN';

/** 业务接口统一挂在 /api/v1 下（ARCH_SPEC §7.1；health/metrics/webhook 无前缀，小程序不直接用）。 */
export const API_BASE_PATH = '/api/v1';
/** 预览/生产由 Cloudflare Tunnel 反向代理到 API；联调可用 createServices({ baseUrl }) 覆盖。 */
export const DEFAULT_API_BASE_URL = 'https://kouantong.pect-dapp.io';

/** 宿主能力超时（毫秒）。 */
export const REQUEST_TIMEOUT_MS = 15000;

export type TradePayMode = 'real' | 'stub';

/**
 * 支付调用模式。默认 stub：甲方暂无小程序 AppID / 支付宝商户号，my.tradePay 走可插拔桩；
 * 真实接入时改为 'real' 并由 createTradePayPort 切换到 MyTradePayPort，业务代码无需改动。
 */
export const TRADE_PAY_MODE: TradePayMode = 'stub';

/** 授权 scope：auth_base 仅换取用户标识，不触发用户信息授权（最小必要）。 */
export const AUTH_SCOPE = 'auth_base';

/** 支付完成后回跳页面（原生小程序页面路径，无前导斜杠）。 */
export const PAY_RETURN_PAGE = 'pages/pay-result/index';

export const SESSION_STORAGE_KEY = 'ktt.session';
export const LOCALE_STORAGE_KEY = 'ktt.locale';
export const PAY_POLL_INTERVAL_MS = 1500;
export const PAY_POLL_TIMEOUT_MS = 30000;
