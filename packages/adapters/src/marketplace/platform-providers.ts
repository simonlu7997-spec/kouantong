/**
 * @ktt/adapters / marketplace / platform-providers —— 拼多多（多多进宝）与京东（联盟）真实 Provider
 *
 * 与 TOP Provider 的职责一致：只做「领域 Port ↔ 官方协议」的映射，
 * 网络调用一律经可注入的 MarketplaceHttpTransport，便于契约测试逐条验证。
 * 两个平台都没有按更新时间增量拉取的官方能力，fetchChanged 退化为分页全量扫描。
 */
import type { MarketplacePort, MarketplaceProduct } from '@ktt/domain-catalog';
import { MarketplaceProviderError } from './errors.ts';
import { buildPddRequest, mapPddProduct, parsePddResponse } from './pdd-protocol.ts';
import { buildJdRequest, mapJdProduct, parseJdQueryResult, parseJdResponse } from './jd-protocol.ts';
import { decodeCursor, encodeCursor } from './protocol.ts';
import type { MarketplaceHttpTransport } from './real-provider.ts';
import { decodePageToken, encodePageToken } from './real-provider.ts';

function defaultTransport(): MarketplaceHttpTransport {
  return {
    async postForm(url, params) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
        body: new URLSearchParams(params).toString(),
      });
      return response.text();
    },
  };
}

export interface RealPddMarketplaceOptions {
  gatewayUrl: string;
  clientId: string;
  clientSecret: string;
  /** 已备案的推广位；缺失时官方返回 60001。 */
  pid: string;
  transport?: MarketplaceHttpTransport;
  now?: () => Date;
}

export class RealPddMarketplaceProvider implements MarketplacePort {
  readonly options: RealPddMarketplaceOptions;
  private readonly transport: MarketplaceHttpTransport;
  private readonly now: () => Date;

  constructor(options: RealPddMarketplaceOptions) {
    this.options = options;
    this.transport = options.transport ?? defaultTransport();
    this.now = options.now ?? (() => new Date());
  }

  /** 多多客 page_size 合法区间是 10–100，这里做夹取而不是报错。 */
  private static clampPageSize(limit: number): number {
    return Math.min(100, Math.max(10, limit));
  }

  private async call(type: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    const request = buildPddRequest({
      gatewayUrl: this.options.gatewayUrl,
      clientId: this.options.clientId,
      clientSecret: this.options.clientSecret,
      type,
      params,
      timestamp: this.now(),
    });
    let raw: string;
    try {
      raw = await this.transport.postForm(request.url, request.params);
    } catch (error) {
      throw new MarketplaceProviderError('MARKETPLACE_NETWORK_ERROR', '多多客 API 调用失败', {
        type,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    return parsePddResponse(raw, type);
  }

  async search(input: {
    queryZh: string;
    categoryCode?: string;
    pageToken?: string;
    limit: number;
  }): Promise<{ items: MarketplaceProduct[]; nextPageToken?: string }> {
    const pageNo = decodePageToken(input.pageToken);
    const pageSize = RealPddMarketplaceProvider.clampPageSize(input.limit);
    const params: Record<string, string> = {
      keyword: input.queryZh,
      page: String(pageNo),
      page_size: String(pageSize),
      sort_type: '0',
      pid: this.options.pid,
    };
    if (input.categoryCode) params.cat_id = input.categoryCode;
    const node = await this.call('pdd.ddk.goods.search', params);
    const nowIso = this.now().toISOString();
    const list = Array.isArray(node.goods_list) ? (node.goods_list as Record<string, unknown>[]) : [];
    const items = list.map((entry) => mapPddProduct(entry, nowIso));
    const total = Number(node.total_count ?? Number.NaN);
    const result: { items: MarketplaceProduct[]; nextPageToken?: string } = { items };
    if (Number.isFinite(total) && pageNo * pageSize < total) {
      result.nextPageToken = encodePageToken(pageNo + 1);
    }
    return result;
  }

  async fetchChanged(input: { cursor?: string; limit: number }): Promise<{ items: MarketplaceProduct[]; cursor?: string }> {
    const cursor = decodeCursor(input.cursor);
    const pageSize = RealPddMarketplaceProvider.clampPageSize(input.limit);
    const node = await this.call('pdd.ddk.goods.search', {
      keyword: '',
      page: String(cursor.pageNo),
      page_size: String(pageSize),
      sort_type: '0',
      pid: this.options.pid,
    });
    const nowIso = this.now().toISOString();
    const list = Array.isArray(node.goods_list) ? (node.goods_list as Record<string, unknown>[]) : [];
    const items = list.map((entry) => mapPddProduct(entry, nowIso));
    const total = Number(node.total_count ?? Number.NaN);
    if (Number.isFinite(total) && cursor.pageNo * pageSize < total) {
      return { items, cursor: encodeCursor({ watermark: null, pageNo: cursor.pageNo + 1 }) };
    }
    return { items, cursor: encodeCursor({ watermark: null, pageNo: 1 }) };
  }
}

export interface RealJdMarketplaceOptions {
  gatewayUrl: string;
  appKey: string;
  appSecret: string;
  /**
   * 官方方法名。当前账号只开通了「精选商品池」与「榜单/补贴货盘」等接口，
   * 关键词搜索 jd.union.open.goods.query 无权限（403），因此默认走 jingfen。
   */
  searchMethod: string;
  changedMethod: string;
  /** 精选池频道 ID（jingfen 的 eliteId），默认 1。 */
  eliteId?: number;
  transport?: MarketplaceHttpTransport;
  now?: () => Date;
}

export class RealJdMarketplaceProvider implements MarketplacePort {
  readonly options: RealJdMarketplaceOptions;
  private readonly transport: MarketplaceHttpTransport;
  private readonly now: () => Date;

  constructor(options: RealJdMarketplaceOptions) {
    this.options = options;
    this.transport = options.transport ?? defaultTransport();
    this.now = options.now ?? (() => new Date());
  }

  private async call(method: string, bizParams: Record<string, unknown>): Promise<Record<string, unknown>> {
    const request = buildJdRequest({
      gatewayUrl: this.options.gatewayUrl,
      appKey: this.options.appKey,
      appSecret: this.options.appSecret,
      method,
      bizParams,
      timestamp: this.now(),
    });
    let raw: string;
    try {
      raw = await this.transport.postForm(request.url, request.params);
    } catch (error) {
      throw new MarketplaceProviderError('MARKETPLACE_NETWORK_ERROR', '京东联盟 API 调用失败', {
        method,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    return parseJdQueryResult(parseJdResponse(raw, method), method);
  }

  async search(input: {
    queryZh: string;
    categoryCode?: string;
    pageToken?: string;
    limit: number;
  }): Promise<{ items: MarketplaceProduct[]; nextPageToken?: string }> {
    const pageNo = decodePageToken(input.pageToken);
    const pageSize = Math.min(100, Math.max(10, input.limit));
    // 精选池不支持关键词检索：先按频道分页拉取，再在本地按中文标题过滤。
    // 这是当前账号权限下的折中方案，等 jd.union.open.goods.query 开通后可换回服务端检索。
    const goodsReq: Record<string, unknown> = {
      eliteId: this.options.eliteId ?? 1,
      pageIndex: pageNo,
      pageSize,
    };
    if (input.categoryCode) goodsReq.cid1 = Number(input.categoryCode);
    const result = await this.call(this.options.searchMethod, { goodsReq });
    const nowIso = this.now().toISOString();
    const list = Array.isArray(result.data) ? (result.data as Record<string, unknown>[]) : [];
    const mapped = list.map((entry) => mapJdProduct(entry, nowIso));
    const keyword = input.queryZh.trim();
    const items = keyword === '' ? mapped : mapped.filter((item) => item.titleZh.includes(keyword));
    const total = Number(result.totalCount ?? Number.NaN);
    const out: { items: MarketplaceProduct[]; nextPageToken?: string } = { items };
    if (Number.isFinite(total) && pageNo * pageSize < total) {
      out.nextPageToken = encodePageToken(pageNo + 1);
    }
    return out;
  }

  async fetchChanged(input: { cursor?: string; limit: number }): Promise<{ items: MarketplaceProduct[]; cursor?: string }> {
    const cursor = decodeCursor(input.cursor);
    const pageSize = Math.min(100, Math.max(10, input.limit));
    const result = await this.call(this.options.changedMethod, {
      goodsReq: { eliteId: this.options.eliteId ?? 1, pageIndex: cursor.pageNo, pageSize },
    });
    const nowIso = this.now().toISOString();
    const list = Array.isArray(result.data) ? (result.data as Record<string, unknown>[]) : [];
    const items = list.map((entry) => mapJdProduct(entry, nowIso));
    const total = Number(result.totalCount ?? Number.NaN);
    if (Number.isFinite(total) && cursor.pageNo * pageSize < total) {
      return { items, cursor: encodeCursor({ watermark: null, pageNo: cursor.pageNo + 1 }) };
    }
    return { items, cursor: encodeCursor({ watermark: null, pageNo: 1 }) };
  }
}
