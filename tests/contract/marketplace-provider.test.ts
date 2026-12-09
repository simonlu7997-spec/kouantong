/**
 * 契约测试：Marketplace Provider（stub/real 切换与官方 API 边界，ARCH_SPEC Task 12）
 */
import { describe, expect, it } from 'vitest';
import type { MarketplaceProduct } from '../../packages/domain-catalog/src/index.ts';
import {
  MarketplaceProviderError,
  StubMarketplaceProvider,
  createMarketplaceProvider,
  type MarketplaceHttpTransport,
} from '../../packages/adapters/src/index.ts';

function product(id: string, modified: string, title = '商品' + id): MarketplaceProduct {
  return {
    sourcePlatform: 'taobao',
    sourceProductId: id,
    titleZh: title,
    sourceUrl: 'https://item.taobao.com/' + id,
    minPriceFen: 100,
    maxPriceFen: 200,
    sourceUpdatedAt: modified,
  };
}

describe('Stub Provider 同步语义', () => {
  it('search 支持关键词过滤与分页令牌', async () => {
    const provider = new StubMarketplaceProvider({
      platform: 'taobao',
      seed: [product('1', '2026-10-08T00:00:00.000Z', '保温杯 A'), product('2', '2026-10-08T01:00:00.000Z', '手套')],
    });
    const first = await provider.search({ queryZh: '', limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.nextPageToken).toBe('2');
    const second = await provider.search({ queryZh: '', limit: 1, pageToken: first.nextPageToken });
    expect(second.items).toHaveLength(1);
    expect(second.nextPageToken).toBeUndefined();
    const filtered = await provider.search({ queryZh: '保温', limit: 10 });
    expect(filtered.items.map((item) => item.sourceProductId)).toEqual(['1']);
  });

  it('fetchChanged 依据水位增量返回，并在末页推进水位', async () => {
    const provider = new StubMarketplaceProvider({ platform: 'taobao', seed: [product('1', '2026-01-01T00:00:00.000Z')] });
    const first = await provider.fetchChanged({ limit: 10 });
    expect(first.items).toHaveLength(1);
    const watermark = first.cursor ?? '';
    provider.addOrUpdate(product('2', '2026-10-08T00:00:00.000Z'));
    const incremental = await provider.fetchChanged({ cursor: watermark, limit: 10 });
    expect(incremental.items.map((item) => item.sourceProductId)).toEqual(['2']);
  });

  it('failNext 注入失败用于验证重试语义', async () => {
    const provider = new StubMarketplaceProvider({ platform: '1688' });
    provider.failNext(new MarketplaceProviderError('MARKETPLACE_NETWORK_ERROR', 'boom'));
    await expect(provider.fetchChanged({ limit: 10 })).rejects.toBeInstanceOf(MarketplaceProviderError);
    await expect(provider.fetchChanged({ limit: 10 })).resolves.toBeDefined();
  });
});

describe('Provider 工厂：stub/real 切换与缺配置失败', () => {
  it('stub 模式返回可用的本地 Provider', async () => {
    const bundle = createMarketplaceProvider({
      mode: 'stub',
      platform: '1688',
      gatewayUrl: 'https://gw.open.1688.com/openapi',
      seed: [product('9', '2026-10-08T00:00:00.000Z')],
    });
    expect(bundle.mode).toBe('stub');
    expect(bundle.platform).toBe('1688');
    const page = await bundle.provider.fetchChanged({ limit: 10 });
    expect(page.items).toHaveLength(1);
  });

  it('real 模式缺平台独立 APP_KEY/APP_SECRET 时直接抛错，不伪造接通', () => {
    let caught: unknown;
    try {
      createMarketplaceProvider({ mode: 'real', platform: 'taobao', gatewayUrl: 'https://eco.taobao.com/router/rest' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MarketplaceProviderError);
    expect((caught as MarketplaceProviderError).code).toBe('MARKETPLACE_CONFIG_INVALID');
    expect((caught as MarketplaceProviderError).details.missing).toContain('MARKETPLACE_TAOBAO_APP_KEY');
  });

  it('未注册适配器的平台直接抛错', () => {
    // 注意：pdd / jd 自 2026-12-06 起已注册适配器，这里改用仍未注册的平台码。
    expect(() =>
      createMarketplaceProvider({
        mode: 'stub',
        platform: 'shein',
        gatewayUrl: 'https://example.com',
      }),
    ).toThrow(MarketplaceProviderError);
  });

  it('real 模式经注入 Transport 组装真实 TOP 请求并解析响应', async () => {
    const seen: Array<{ url: string; params: Record<string, string> }> = [];
    const transport: MarketplaceHttpTransport = {
      async postForm(url, params) {
        seen.push({ url, params });
        return JSON.stringify({
          taobao_items_onsale_get_response: {
            total_results: 1,
            page_no: 1,
            page_size: 20,
            items: {
              item: [{ num_iid: '77', title: '测试商品', detail_url: 'https://x/77', price: '9.90', modified: '2026-10-08 10:00:00' }],
            },
          },
        });
      },
    };
    const bundle = createMarketplaceProvider(
      {
        mode: 'real',
        platform: 'taobao',
        gatewayUrl: 'https://eco.taobao.com/router/rest',
        appKey: 'app-key',
        appSecret: 'app-secret',
      },
      { transport },
    );
    const page = await bundle.provider.fetchChanged({ limit: 20 });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.params.method).toBe('taobao.items.onsale.get');
    expect(seen[0]?.params.sign).toMatch(/^[0-9A-F]{32}$/);
    expect(page.items[0]?.sourceProductId).toBe('77');
    expect(page.items[0]?.minPriceFen).toBe(990);
  });

  it('real 模式把官方限流响应映射为 RATE_LIMITED', async () => {
    const transport: MarketplaceHttpTransport = {
      async postForm() {
        return JSON.stringify({ error_response: { code: 15, msg: 'flow', sub_code: 'isv.rate-limit' } });
      },
    };
    const bundle = createMarketplaceProvider(
      { mode: 'real', platform: '1688', gatewayUrl: 'https://gw.open.1688.com/openapi', appKey: 'a', appSecret: 's' },
      { transport },
    );
    await expect(bundle.provider.fetchChanged({ limit: 10 })).rejects.toMatchObject({
      code: 'MARKETPLACE_RATE_LIMITED',
    });
  });
});
