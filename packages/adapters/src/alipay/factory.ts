/**
 * @ktt/adapters / alipay / factory —— Provider 选择与切换（ARCH_SPEC Task 11 前提）
 *
 * 环境变量 ALIPAY_PROVIDER：
 *   - 'stub'（默认）：本地可插拔实现，无商户号也能跑通完整支付/分账/退款/对账链路，验签仍为真实 RSA2；
 *   - 'real'：真实支付宝开放平台，需 APP_ID + 应用私钥 + 支付宝公钥，缺一即显式报错（不伪造“已接通”）。
 */
import type { PaymentPort } from '@ktt/domain-payment';
import { AlipayProviderError } from './errors.ts';
import { RealAlipayProvider, type AlipayHttpTransport } from './real-provider.ts';
import { StubAlipayProvider } from './stub-provider.ts';

export type AlipayProviderMode = 'stub' | 'real';

export interface AlipayConfigInput {
  mode: AlipayProviderMode;
  gatewayUrl: string;
  appId?: string | null;
  sellerId?: string | null;
  privateKey?: string | null;
  publicKey?: string | null;
  notifyUrl?: string | null;
  /** H5 同步回跳站点根地址（wap.pay 拼 return_url 用）。 */
  returnUrlBase?: string | null;
  sandbox?: boolean;
}

export interface AlipayProviderBundle {
  mode: AlipayProviderMode;
  appId: string | null;
  sellerId: string | null;
  provider: PaymentPort;
}

export interface CreateAlipayProviderDeps {
  transport?: AlipayHttpTransport;
  now?: () => Date;
}

export function createAlipayProvider(config: AlipayConfigInput, deps: CreateAlipayProviderDeps = {}): AlipayProviderBundle {
  if (config.mode === 'real') {
    const missing: string[] = [];
    if (!config.appId) missing.push('ALIPAY_APP_ID');
    if (!config.privateKey) missing.push('ALIPAY_PRIVATE_KEY');
    if (!config.publicKey) missing.push('ALIPAY_PUBLIC_KEY');
    if (missing.length > 0) {
      throw new AlipayProviderError('ALIPAY_CONFIG_INVALID', 'ALIPAY_PROVIDER=real 但缺少必需配置：' + missing.join(', '), {
        missing,
      });
    }
    const provider = new RealAlipayProvider({
      gatewayUrl: config.gatewayUrl,
      appId: config.appId as string,
      sellerId: config.sellerId ?? null,
      privateKey: config.privateKey as string,
      publicKey: config.publicKey as string,
      notifyUrl: config.notifyUrl ?? null,
      returnUrlBase: config.returnUrlBase ?? null,
      ...(deps.transport ? { transport: deps.transport } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });
    return { mode: 'real', appId: config.appId ?? null, sellerId: config.sellerId ?? null, provider };
  }

  const provider = new StubAlipayProvider({
    appId: config.appId ?? null,
    sellerId: config.sellerId ?? null,
    privateKey: config.privateKey ?? null,
    publicKey: config.publicKey ?? null,
  });
  return { mode: 'stub', appId: config.appId ?? null, sellerId: config.sellerId ?? null, provider };
}
