/**
 * @ktt/adapters / marketplace / real-provider —— 1688/淘宝开放平台真实协议实现（ARCH_SPEC §7.8）
 *
 * 现状（与 Task 11 支付宝一致）：甲方暂无 1688/淘宝开放平台 App Key，因此本实现是「协议就绪、待接入」：
 * - 请求组装、TOP 签名、响应解析、错误映射、分页与增量游标均按开放平台规则实现；
 * - 所有网络调用经可注入的 MarketplaceHttpTransport（默认全局 fetch）；
 * - 缺少 APP_KEY/APP_SECRET 时工厂显式报错，绝不伪造「已接通」；
 * - 官方方法名（searchMethod / changedMethod）可配置，待 App Key 类目权限确认后按实际填写。
 */
import type { MarketplaceProduct, MarketplacePort, SourcePlatform } from '@ktt/domain-catalog';
import { MarketplaceProviderError } from './errors.ts';
import { buildTopRequest, decodeCursor, parseTopPage, parseTopResponse, type TopSignMethod } from './protocol.ts';

export interface MarketplaceHttpTransport {
  /** POST application/x-www-form-urlencoded，返回响应报文原文。 */
  postForm(url: string, params: Record<string, string>): Promise<string>;
}

export interface RealMarketplaceOptions {
  platform: SourcePlatform;
  gatewayUrl: string;
  appKey: string;
  appSecret: string;
  signMethod?: TopSignMethod;
  searchMethod: string;
  changedMethod: string;
  transport?: MarketplaceHttpTransport;
  now?: () => Date;
}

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

export function encodePageToken(pageNo: number): string {
  return 'page:' + String(pageNo);
}

export function decodePageToken(token?: string): number {
  if (!token) return 1;
  const match = /^page:(\d+)$/.exec(token);
  const pageNo = match ? Number(match[1]) : Number.NaN;
  if (!Number.isInteger(pageNo) || pageNo < 1) {
    throw new MarketplaceProviderError('MARKETPLACE_CURSOR_INVALID', '分页令牌非法', { token });
  }
  return pageNo;
}

export class RealMarketplaceProvider implements MarketplacePort {
  readonly options: RealMarketplaceOptions;
  private readonly transport: MarketplaceHttpTransport;
  private readonly now: () => Date;

  constructor(options: RealMarketplaceOptions) {
    this.options = options;
    this.transport = options.transport ?? defaultTransport();
    this.now = options.now ?? (() => new Date());
  }

  private async call(method: string, params: Record<string, string | number>): Promise<Record<string, unknown>> {
    const requestParams: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(params)) requestParams[key] = value;
    const request = buildTopRequest({
      gatewayUrl: this.options.gatewayUrl,
      appKey: this.options.appKey,
      appSecret: this.options.appSecret,
      method,
      params: requestParams,
      timestamp: this.now(),
      ...(this.options.signMethod ? { signMethod: this.options.signMethod } : {}),
    });
    let raw: string;
    try {
      raw = await this.transport.postForm(request.url, request.params);
    } catch (error) {
      throw new MarketplaceProviderError('MARKETPLACE_NETWORK_ERROR', '官方商品 API 调用失败', {
        method,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    return parseTopResponse(raw, method);
  }

  async search(input: {
    queryZh: string;
    categoryCode?: string;
    pageToken?: string;
    limit: number;
  }): Promise<{ items: MarketplaceProduct[]; nextPageToken?: string }> {
    const pageNo = decodePageToken(input.pageToken);
    const params: Record<string, string | number> = {
      q: input.queryZh,
      page_no: pageNo,
      page_size: input.limit,
      fields: 'num_iid,title,detail_url,pic_url,price,modified,seller_nick,cid',
    };
    if (input.categoryCode) params.category_code = input.categoryCode;
    const node = await this.call(this.options.searchMethod, params);
    const page = parseTopPage(node, {
      platform: this.options.platform,
      watermark: null,
      pageNo,
      pageSize: input.limit,
    });
    const nodePageNo = Number(node.page_no ?? pageNo);
    const total = Number(node.total_results ?? Number.NaN);
    const result: { items: MarketplaceProduct[]; nextPageToken?: string } = { items: page.items };
    if (Number.isFinite(total) && nodePageNo * input.limit < total) {
      result.nextPageToken = encodePageToken(nodePageNo + 1);
    }
    return result;
  }

  async fetchChanged(input: { cursor?: string; limit: number }): Promise<{ items: MarketplaceProduct[]; cursor?: string }> {
    const cursor = decodeCursor(input.cursor);
    const params: Record<string, string | number> = {
      page_no: cursor.pageNo,
      page_size: input.limit,
      fields: 'num_iid,title,detail_url,pic_url,price,modified,seller_nick,cid',
    };
    if (cursor.watermark) params.start_modified = cursor.watermark;
    const node = await this.call(this.options.changedMethod, params);
    const page = parseTopPage(node, {
      platform: this.options.platform,
      watermark: cursor.watermark,
      pageNo: cursor.pageNo,
      pageSize: input.limit,
    });
    return page.cursor ? { items: page.items, cursor: page.cursor } : { items: page.items };
  }
}

