/**
 * 契约测试：1688/淘宝 TOP 协议编解码（ARCH_SPEC Task 12 / §7.8）
 * 逐条验证签名、请求组装、响应解析、错误映射、分页与增量游标。
 */
import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildTopRequest,
  canonicalizeTopParams,
  decodeCursor,
  encodeCursor,
  mapTopError,
  moneyToFen,
  parseTopPage,
  parseTopResponse,
  signTopParams,
} from '../../packages/adapters/src/index.ts';
import { MarketplaceProviderError } from '../../packages/adapters/src/marketplace/errors.ts';

const SECRET = 'ktt-secret';

describe('TOP 签名与请求组装', () => {
  it('canonicalizeTopParams 剔除 sign/空值并按参数名 ASCII 升序拼接 k+v', () => {
    const canonical = canonicalizeTopParams({
      sign: 'IGNORED',
      b: '2',
      a: '1',
      empty: '',
      missing: undefined,
      nil: null,
      z: '3',
    });
    expect(canonical).toBe('a1b2z3');
  });

  it('MD5 签名符合 MD5(secret + canonical + secret) 规范且为大写十六进制', () => {
    const params = { method: 'taobao.items.onsale.get', app_key: '123456', timestamp: '2026-10-08 12:00:00' };
    const canonical = canonicalizeTopParams(params);
    const expected = createHash('md5').update(SECRET + canonical + SECRET, 'utf8').digest('hex').toUpperCase();
    const sign = signTopParams(params, SECRET, 'md5');
    expect(sign).toBe(expected);
    expect(sign).toMatch(/^[0-9A-F]{32}$/);
  });

  it('hmac-sha256 签名符合 HmacSHA256(canonical, secret) 规范', () => {
    const params = { method: 'alibaba.product.search', app_key: 'abc' };
    const canonical = canonicalizeTopParams(params);
    const expected = createHmac('sha256', SECRET).update(canonical, 'utf8').digest('hex').toUpperCase();
    expect(signTopParams(params, SECRET, 'hmac-sha256')).toBe(expected);
  });

  it('任一参数变化都会改变签名（防篡改）', () => {
    const base = { method: 'm', app_key: 'k', timestamp: '2026-10-08 12:00:00' };
    const changed = { ...base, timestamp: '2026-10-08 12:00:01' };
    expect(signTopParams(base, SECRET)).not.toBe(signTopParams(changed, SECRET));
  });

  it('buildTopRequest 组装 public 参数 + sign，且可用同一公式复算', () => {
    const request = buildTopRequest({
      gatewayUrl: 'https://eco.taobao.com/router/rest',
      appKey: '123456',
      appSecret: SECRET,
      method: 'taobao.items.onsale.get',
      params: { page_no: 1, page_size: 20 },
      timestamp: new Date('2026-10-08T04:00:00Z'),
      signMethod: 'md5',
    });
    expect(request.url).toBe('https://eco.taobao.com/router/rest');
    expect(request.params.method).toBe('taobao.items.onsale.get');
    expect(request.params.format).toBe('json');
    expect(request.params.v).toBe('2.0');
    expect(request.params.page_no).toBe('1');
    expect(request.params.timestamp).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    const recomputed = signTopParams(request.params, SECRET, 'md5');
    expect(request.params.sign).toBe(recomputed);
  });
});

describe('TOP 响应解析与错误映射', () => {
  const method = 'taobao.items.onsale.get';
  const responseKey = 'taobao_items_onsale_get_response';

  it('解析成功响应节点', () => {
    const raw = JSON.stringify({ [responseKey]: { total_results: 1, items: { item: [] } } });
    const node = parseTopResponse(raw, method);
    expect(node.total_results).toBe(1);
  });

  it('error_response 映射为限流错误', () => {
    const raw = JSON.stringify({ error_response: { code: 15, msg: 'flow', sub_code: 'isv.rate-limit' } });
    let caught: unknown;
    try {
      parseTopResponse(raw, method);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MarketplaceProviderError);
    expect((caught as MarketplaceProviderError).code).toBe('MARKETPLACE_RATE_LIMITED');
  });

  it('非限流错误映射为响应错误并保留 sub_code 详情', () => {
    const error = mapTopError({ code: 40, msg: 'bad param', sub_code: 'isv.invalid-parameter' }, method);
    expect(error.code).toBe('MARKETPLACE_RESPONSE_ERROR');
    expect(error.details.sub_code).toBe('isv.invalid-parameter');
  });

  it('非 JSON 响应与缺少响应节点都显式报错', () => {
    expect(() => parseTopResponse('<html>', method)).toThrow(MarketplaceProviderError);
    expect(() => parseTopResponse(JSON.stringify({ ok: true }), method)).toThrow(MarketplaceProviderError);
  });
});

describe('增量游标与分页', () => {
  it('游标编码/解码往返一致', () => {
    const encoded = encodeCursor({ watermark: '2026-10-08T04:00:00.000Z', pageNo: 3 });
    expect(decodeCursor(encoded)).toEqual({ watermark: '2026-10-08T04:00:00.000Z', pageNo: 3 });
    expect(decodeCursor(encodeCursor({ watermark: null, pageNo: 1 }))).toEqual({ watermark: null, pageNo: 1 });
  });

  it('非法游标抛 MARKETPLACE_CURSOR_INVALID，绝不静默重置', () => {
    let caught: unknown;
    try {
      decodeCursor('not-a-cursor');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MarketplaceProviderError);
    expect((caught as MarketplaceProviderError).code).toBe('MARKETPLACE_CURSOR_INVALID');
  });

  it('中间页返回下一页游标，末页把水位推进到最大 modified', () => {
    const node = {
      total_results: 3,
      page_no: 1,
      page_size: 2,
      items: {
        item: [
          { num_iid: '1', title: 'a', detail_url: 'https://x/1', price: '1.50', modified: '2026-10-08 10:00:00' },
          { num_iid: '2', title: 'b', detail_url: 'https://x/2', price: '2.00', modified: '2026-10-08 11:00:00' },
        ],
      },
    };
    const mid = parseTopPage(node, { platform: 'taobao', watermark: null, pageNo: 1, pageSize: 2 });
    expect(mid.items).toHaveLength(2);
    expect(mid.items[0]?.minPriceFen).toBe(150);
    expect(decodeCursor(mid.cursor).pageNo).toBe(2);
    expect(decodeCursor(mid.cursor).watermark).toBeNull();

    const last = parseTopPage(
      { total_results: 2, page_no: 1, page_size: 2, items: { item: node.items.item } },
      { platform: 'taobao', watermark: null, pageNo: 1, pageSize: 2 },
    );
    expect(decodeCursor(last.cursor).watermark).toBe(new Date('2026-10-08 11:00:00').toISOString());
    expect(decodeCursor(last.cursor).pageNo).toBe(1);
  });

  it('金额解析为分且拒绝非法输入', () => {
    expect(moneyToFen('12.34')).toBe(1234);
    expect(moneyToFen(3)).toBe(300);
    expect(moneyToFen('abc')).toBeNull();
  });
});
