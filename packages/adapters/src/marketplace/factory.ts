/**
 * @ktt/adapters / marketplace / factory —— Marketplace Provider 选择与切换
 *
 * 环境变量 MARKETPLACE_PROVIDER：
 *   - 'stub'（默认）：本地可插拔实现，无 App Key 也能跑通分页/增量游标/去重/重试全链路；
 *   - 'real'：真实 1688/淘宝开放平台，按平台使用独立 APP_KEY + APP_SECRET，缺一即显式报错（不伪造「已接通」）。
 */
import type { MarketplacePort, SourcePlatform } from '@ktt/domain-catalog';
import { MarketplaceProviderError } from './errors.ts';
import { RealMarketplaceProvider, type MarketplaceHttpTransport } from './real-provider.ts';
import { RealJdMarketplaceProvider, RealPddMarketplaceProvider } from './platform-providers.ts';
import { StubMarketplaceProvider, type StubMarketplaceOptions } from './stub-provider.ts';

export type MarketplaceProviderMode = 'stub' | 'real';

/** 默认官方方法名（占位，待 App Key 类目权限确认后通过配置覆盖）。 */
export const DEFAULT_MARKETPLACE_METHODS: Record<string, { search: string; changed: string }> = {
  taobao: { search: 'taobao.tbk.dg.material.optional', changed: 'taobao.items.onsale.get' },
  '1688': { search: 'alibaba.product.search', changed: 'alibaba.product.getChanged' },
  // 拼多多：搜索即唯一入口，没有按更新时间增量拉取的官方能力。
  pdd: { search: 'pdd.ddk.goods.search', changed: 'pdd.ddk.goods.search' },
  // 京东联盟：关键词搜索接口（goods.query）当前账号无权限，改走精选商品池 + 本地关键词过滤。
  jd: { search: 'jd.union.open.goods.jingfen.query', changed: 'jd.union.open.goods.jingfen.query' },
};

export function marketplaceCredentialEnvNames(platform: SourcePlatform): { appKey: string; appSecret: string } {
  const token = platform.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  return {
    appKey: 'MARKETPLACE_' + token + '_APP_KEY',
    appSecret: 'MARKETPLACE_' + token + '_APP_SECRET',
  };
}

export interface MarketplaceConfigInput {
  mode: MarketplaceProviderMode;
  platform: SourcePlatform;
  gatewayUrl: string;
  appKey?: string | null;
  appSecret?: string | null;
  appKeyName?: string;
  appSecretName?: string;
  signMethod?: 'md5' | 'hmac-sha256';
  searchMethod?: string;
  changedMethod?: string;
  /** 拼多多专用：已备案的推广位 PID（缺失时官方返回 60001）。 */
  pid?: string | null;
  /** 京东精选池频道 ID（默认 4：日用百货/工具）。 */
  eliteId?: number | null;
  /** stub 模式的本地种子数据。 */
  seed?: StubMarketplaceOptions['seed'];
}

export interface MarketplaceProviderBundle {
  mode: MarketplaceProviderMode;
  platform: SourcePlatform;
  provider: MarketplacePort;
}

export interface CreateMarketplaceProviderDeps {
  transport?: MarketplaceHttpTransport;
  now?: () => Date;
}

export const MARKTPLACE_MODE = 'MARKETPLACE_PROVIDER';

export function createMarketplaceProvider(
  config: MarketplaceConfigInput,
  deps: CreateMarketplaceProviderDeps = {},
): MarketplaceProviderBundle {
  const methods = DEFAULT_MARKETPLACE_METHODS[config.platform];
  if (!methods) {
    throw new MarketplaceProviderError(
      'MARKETPLACE_CONFIG_INVALID',
      '商品源平台未注册官方适配器：' + config.platform,
      { platform: config.platform, reason: 'adapter_not_registered' },
    );
  }

  if (config.mode === 'real') {
    const missing: string[] = [];
    const defaultNames = marketplaceCredentialEnvNames(config.platform);
    if (!config.appKey) missing.push(config.appKeyName ?? defaultNames.appKey);
    if (!config.appSecret) missing.push(config.appSecretName ?? defaultNames.appSecret);
    if (missing.length > 0) {
      throw new MarketplaceProviderError(
        'MARKETPLACE_CONFIG_INVALID',
        'MARKETPLACE_PROVIDER=real 但缺少必需配置：' + missing.join(', '),
        { missing },
      );
    }
    if (config.platform === 'pdd') {
      if (!config.pid) {
        throw new MarketplaceProviderError(
          'MARKETPLACE_CONFIG_INVALID',
          'MARKETPLACE_PROVIDER=real 但缺少必需配置：MARKETPLACE_PDD_PID（需先在多多进宝完成推广者备案）',
          { missing: ['MARKETPLACE_PDD_PID'] },
        );
      }
      const pddProvider = new RealPddMarketplaceProvider({
        gatewayUrl: config.gatewayUrl,
        clientId: config.appKey as string,
        clientSecret: config.appSecret as string,
        pid: config.pid,
        ...(deps.transport ? { transport: deps.transport } : {}),
        ...(deps.now ? { now: deps.now } : {}),
      });
      return { mode: 'real', platform: config.platform, provider: pddProvider };
    }
    if (config.platform === 'jd') {
      const jdProvider = new RealJdMarketplaceProvider({
        gatewayUrl: config.gatewayUrl,
        appKey: config.appKey as string,
        appSecret: config.appSecret as string,
        searchMethod: config.searchMethod ?? methods.search,
        changedMethod: config.changedMethod ?? methods.changed,
        ...(config.eliteId ? { eliteId: config.eliteId } : {}),
        ...(deps.transport ? { transport: deps.transport } : {}),
        ...(deps.now ? { now: deps.now } : {}),
      });
      return { mode: 'real', platform: config.platform, provider: jdProvider };
    }
    const provider = new RealMarketplaceProvider({
      platform: config.platform,
      gatewayUrl: config.gatewayUrl,
      appKey: config.appKey as string,
      appSecret: config.appSecret as string,
      searchMethod: config.searchMethod ?? methods.search,
      changedMethod: config.changedMethod ?? methods.changed,
      ...(config.signMethod ? { signMethod: config.signMethod } : {}),
      ...(deps.transport ? { transport: deps.transport } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });
    return { mode: 'real', platform: config.platform, provider };
  }

  const provider = new StubMarketplaceProvider({
    platform: config.platform,
    ...(config.seed ? { seed: config.seed } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });
  return { mode: 'stub', platform: config.platform, provider };
}
