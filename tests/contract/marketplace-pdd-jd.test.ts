/**
 * 契约测试：拼多多（多多进宝）与京东（联盟）协议适配器
 *
 * 这里锁定两条最容易被改坏的规则：
 * 1) 拼多多 timestamp 必须是 Unix 秒（不是 yyyy-MM-dd HH:mm:ss）；
 * 2) 京东业务参数必须序列化进 360buy_param_json，且响应节点名拼写是 _responce。
 */
import { describe, expect, it } from 'vitest';
import type { MarketplaceHttpTransport } from '../../packages/adapters/src/marketplace/index.ts';
import {
  MarketplaceProviderError,
  RealPddMarketplaceProvider,
  buildJdRequest,
  buildPddRequest,
  createMarketplaceProvider,
  formatPddTimestamp,
  mapJdProduct,
  mapPddProduct,
  parseJdQueryResult,
  parseJdResponse,
  parsePddResponse,
  signJdParams,
  signPddParams,
} from '../../packages/adapters/src/marketplace/index.ts';

const NOW = new Date('2026-12-06T12:00:00+08:00');

function memoryTransport(handler: (url: string, params: Record<string, string>) => string): MarketplaceHttpTransport {
  return { async postForm(url, params) { return handler(url, params); } };
}

describe('拼多多协议：签名与时间戳', () => {
  it('timestamp 必须是 Unix 秒，不能是格式化日期', () => {
    expect(formatPddTimestamp(NOW)).toBe('1796529600');
    expect(formatPddTimestamp(NOW)).toMatch(/^\d{10}$/);
  });

  it('签名为大写 MD5(secret + sorted(k+v) + secret)', () => {
    const params = { b: '2', a: '1', sign: 'ignored' };
    const sign = signPddParams(params, 'sec');
    expect(sign).toMatch(/^[0-9A-F]{32}$/);
    expect(sign).toBe(signPddParams({ a: '1', b: '2' }, 'sec'));
  });

  it('请求体包含 type/client_id/data_type/timestamp/sign，且时间戳是数字串', () => {
    const req = buildPddRequest({
      gatewayUrl: 'https://gw-api.pinduoduo.com/api/router',
      clientId: 'cid',
      clientSecret: 'sec',
      type: 'pdd.ddk.goods.search',
      params: { keyword: '保温杯', page: '1', page_size: '10' },
      timestamp: NOW,
    });
    expect(req.params.type).toBe('pdd.ddk.goods.search');
    expect(req.params.client_id).toBe('cid');
    expect(req.params.data_type).toBe('JSON');
    expect(req.params.timestamp).toBe('1796529600');
    expect(req.params.sign).toMatch(/^[0-9A-F]{32}$/);
  });
});

describe('拼多多协议：响应解析与归一化', () => {
  it('解析 goods_list 并把「分」原样落到 minPriceFen', () => {
    const raw = JSON.stringify({
      goods_search_response: {
        total_count: 2,
        goods_list: [
          { goods_id: 1001, goods_name: '保温杯 A', min_group_price: 2990, max_group_price: 3990, goods_thumbnail_url: 'https://img/1.jpg', sales_tip: '1万+' },
          { goods_id: 1002, goods_name: '保温杯 B', min_group_price: 1990 },
        ],
      },
    });
    const node = parsePddResponse(raw, 'pdd.ddk.goods.search');
    const list = node.goods_list as Record<string, unknown>[];
    const first = mapPddProduct(list[0]!, '2026-12-06T04:00:00.000Z');
    expect(first.sourcePlatform).toBe('pdd');
    expect(first.sourceProductId).toBe('1001');
    expect(first.minPriceFen).toBe(2990);
    expect(first.maxPriceFen).toBe(3990);
    expect(first.sourceUrl).toContain('goods_id=1001');
    const second = mapPddProduct(list[1]!, '2026-12-06T04:00:00.000Z');
    expect(second.maxPriceFen).toBe(1990);
  });

  it('60001（推广位未备案）映射为 MARKETPLACE_RESPONSE_ERROR 并保留子码', () => {
    const raw = JSON.stringify({
      error_response: { error_code: 60001, error_msg: '业务服务错误', sub_code: '60001', sub_msg: '未传入已经授权备案过的相关参数(pid/custom_parameters)' },
    });
    try {
      parsePddResponse(raw, 'pdd.ddk.goods.search');
      expect.unreachable('应当抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(MarketplaceProviderError);
      const typed = error as MarketplaceProviderError;
      expect(typed.code).toBe('MARKETPLACE_RESPONSE_ERROR');
      expect(typed.details.sub_code).toBe('60001');
    }
  });
});

describe('拼多多 Provider：分页与 page_size 夹取', () => {
  it('limit=3 时按官方下限发 10，并按 total_count 给出下一页令牌', async () => {
    let sent: Record<string, string> = {};
    const provider = new RealPddMarketplaceProvider({
      gatewayUrl: 'https://gw-api.pinduoduo.com/api/router',
      clientId: 'cid',
      clientSecret: 'sec',
      pid: '45047896_319683368',
      now: () => NOW,
      transport: memoryTransport((_url, params) => {
        sent = params;
        return JSON.stringify({
          goods_search_response: { total_count: 25, goods_list: [{ goods_id: 1, goods_name: 'A', min_group_price: 100 }] },
        });
      }),
    });
    const page = await provider.search({ queryZh: '保温杯', limit: 3 });
    expect(sent.page_size).toBe('10');
    expect(sent.pid).toBe('45047896_319683368');
    expect(page.items).toHaveLength(1);
    expect(page.nextPageToken).toBe('page:2');
  });
});

describe('京东协议：参数序列化与响应解析', () => {
  it('业务参数进 360buy_param_json，时间戳为格式化日期', () => {
    const req = buildJdRequest({
      gatewayUrl: 'https://api.jd.com/routerjson',
      appKey: 'jdkey',
      appSecret: 'jdsec',
      method: 'jd.union.open.goods.query',
      bizParams: { goodsReqDTO: { keyword: '保温杯', pageIndex: 1, pageSize: 20 } },
      timestamp: NOW,
    });
    expect(req.params.timestamp).toBe('2026-12-06 12:00:00');
    expect(JSON.parse(req.params['360buy_param_json']!).goodsReqDTO.keyword).toBe('保温杯');
    expect(req.params.sign).toMatch(/^[0-9A-F]{32}$/);
  });

  it('签名为大写 MD5(secret + sorted(k+v) + secret)', () => {
    expect(signJdParams({ b: '2', a: '1' }, 'sec')).toBe(signJdParams({ a: '1', b: '2' }, 'sec'));
  });

  it('响应节点名是 _responce，queryResult 需二次解析', () => {
    const raw = JSON.stringify({
      jd_union_open_goods_query_responce: {
        code: '0',
        queryResult: JSON.stringify({
          code: 200,
          data: [
            { skuId: 7001, skuName: '京东保温杯', priceInfo: { lowestPrice: 19.9, price: 29.9 }, imgUrl: 'https://img/2.jpg', materialUrl: 'https://u.jd.com/x' },
          ],
          totalCount: 100,
        }),
      },
    });
    const result = parseJdQueryResult(parseJdResponse(raw, 'jd.union.open.goods.query'), 'jd.union.open.goods.query');
    const product = mapJdProduct((result.data as Record<string, unknown>[])[0]!, '2026-12-06T04:00:00.000Z');
    expect(product.sourcePlatform).toBe('jd');
    expect(product.minPriceFen).toBe(1990);
    expect(product.maxPriceFen).toBe(2990);
    expect(product.sourceUrl).toBe('https://u.jd.com/x');
  });
});

describe('工厂：新平台的配置校验', () => {
  it('拼多多 real 模式缺 pid 时显式报错，点名环境变量', () => {
    expect(() =>
      createMarketplaceProvider({
        mode: 'real',
        platform: 'pdd',
        gatewayUrl: 'https://gw-api.pinduoduo.com/api/router',
        appKey: 'cid',
        appSecret: 'sec',
      }),
    ).toThrowError(/MARKETPLACE_PDD_PID/);
  });

  it('京东 real 模式缺凭据时点名 MARKETPLACE_JD_APP_KEY', () => {
    try {
      createMarketplaceProvider({ mode: 'real', platform: 'jd', gatewayUrl: 'https://api.jd.com/routerjson' });
      expect.unreachable('应当抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(MarketplaceProviderError);
      expect(String((error as MarketplaceProviderError).message)).toContain('MARKETPLACE_JD_APP_KEY');
    }
  });
});
