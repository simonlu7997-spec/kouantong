/**
 * @ktt/adapters / marketplace / jd-bigfield —— 京东商品大字段（场景 1）。
 *
 * 实测（2026-12-10）：
 * - 参数必须是 goodsReq: { sceneId: 1, itemIds: [<商转 itemId>] }；
 * - sceneId 2–8 返回 440（当前账号无该枚举权限）；
 * - 只传 skuIds 或数字 skuId 会 400/441；skuIds 与 itemIds 同时传会 400；
 * - 单次批量上限 10（20 条返回 1002011 查询超过上限）。
 */
import type { MarketplaceHttpTransport } from './real-provider.ts';
import { buildJdRequest, parseJdQueryResult, parseJdResponse } from './jd-protocol.ts';

export const JD_BIGFIELD_METHOD = 'jd.union.open.goods.bigfield.query';
export const JD_BIGFIELD_SCENE_ID = 1;
export const JD_BIGFIELD_MAX_BATCH = 10;

export interface JdBigfieldOptions {
  gatewayUrl: string;
  appKey: string;
  appSecret: string;
  transport?: MarketplaceHttpTransport;
  now?: () => Date;
}

export interface JdBigfieldRecord {
  itemId: string;
  mainSkuId: string | null;
  productId: string | null;
  skuName: string | null;
  skuStatus: string | null;
  /** 图文详情长图（已统一改写为 https）。 */
  detailImages: string[];
  /** 主图集（已统一改写为 https）。 */
  gallery: string[];
  /** 商品参数：name/value 列表（由 propGroups 解析；解析不到为空）。 */
  params: Array<{ name: string; value: string }>;
  /** 原始 baseBigFieldInfo，便于后续按需扩展。 */
  baseBigFieldInfo: unknown;
  categoryInfo: unknown;
}

function toHttps(url: string): string {
  const trimmed = url.trim();
  if (trimmed === '') return '';
  if (trimmed.startsWith('//')) return 'https:' + trimmed;
  return trimmed.replace(/^http:\/\//i, 'https://');
}

/** propGroups 是字符串化的 JSON：{"propGroups":"[{\"atts\":[{attName,attVals:[{attValName}]}]}]"} */
export function parsePropGroups(raw: unknown): Array<{ name: string; value: string }> {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  let groups: unknown;
  try {
    groups = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(groups)) return [];
  const out: Array<{ name: string; value: string }> = [];
  for (const group of groups) {
    const atts = (group as Record<string, unknown>)?.atts;
    if (!Array.isArray(atts)) continue;
    for (const att of atts) {
      const node = att as Record<string, unknown>;
      const name = node.attName ? String(node.attName) : '';
      const vals = Array.isArray(node.attVals) ? node.attVals : [];
      const value = vals
        .map((item) => String((item as Record<string, unknown>)?.attValName ?? ''))
        .filter((text) => text !== '')
        .join(' / ');
      if (name !== '' && value !== '') out.push({ name, value });
    }
  }
  return out.slice(0, 40);
}

export function mapJdBigfield(node: Record<string, unknown>): JdBigfieldRecord {
  const detailRaw = typeof node.detailImages === 'string' ? node.detailImages : '';
  const detailImages = detailRaw
    .split(',')
    .map((url) => toHttps(url))
    .filter((url) => url !== '');
  const imageInfo = (node.imageInfo ?? {}) as Record<string, unknown>;
  const gallery = Array.isArray(imageInfo.imageList)
    ? (imageInfo.imageList as Array<Record<string, unknown>>)
        .map((item) => toHttps(String(item?.url ?? '')))
        .filter((url) => url !== '')
    : [];
  const base = (node.baseBigFieldInfo ?? {}) as Record<string, unknown>;
  const params = parsePropGroups(base.propGroups);
  return {
    itemId: node.itemId ? String(node.itemId) : '',
    mainSkuId: node.mainSkuId ? String(node.mainSkuId) : null,
    productId: node.productId ? String(node.productId) : null,
    skuName: node.skuName ? String(node.skuName) : null,
    skuStatus: node.skuStatus ? String(node.skuStatus) : null,
    detailImages,
    gallery,
    params,
    baseBigFieldInfo: node.baseBigFieldInfo ?? null,
    categoryInfo: node.categoryInfo ?? null,
  };
}

function defaultTransport(): MarketplaceHttpTransport {
  return {
    async postForm(url: string, params: Record<string, string>): Promise<string> {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
      });
      return response.text();
    },
  };
}

export class RealJdBigfieldProvider {
  readonly options: JdBigfieldOptions;
  private readonly transport: MarketplaceHttpTransport;
  private readonly now: () => Date;

  constructor(options: JdBigfieldOptions) {
    this.options = options;
    this.transport = options.transport ?? defaultTransport();
    this.now = options.now ?? (() => new Date());
  }

  /** 批量拉取；调用方负责按 ≤10 分批（服务端有 1002011 上限）。 */
  async fetch(input: { itemIds: string[] }): Promise<JdBigfieldRecord[]> {
    const itemIds = input.itemIds.filter((id) => id.trim() !== '').slice(0, JD_BIGFIELD_MAX_BATCH);
    if (itemIds.length === 0) return [];
    const request = buildJdRequest({
      gatewayUrl: this.options.gatewayUrl,
      appKey: this.options.appKey,
      appSecret: this.options.appSecret,
      method: JD_BIGFIELD_METHOD,
      bizParams: { goodsReq: { sceneId: JD_BIGFIELD_SCENE_ID, itemIds } },
      timestamp: this.now(),
    });
    const raw = await this.transport.postForm(request.url, request.params);
    const node = parseJdResponse(raw, JD_BIGFIELD_METHOD);
    const result = parseJdQueryResult(node, JD_BIGFIELD_METHOD);
    const list = Array.isArray(result.data) ? (result.data as Record<string, unknown>[]) : [];
    return list.map(mapJdBigfield);
  }
}
