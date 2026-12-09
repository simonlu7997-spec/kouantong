/**
 * @ktt/adapters / marketplace / pdd-protocol —— 多多进宝（拼多多）开放平台协议实现
 *
 * 与 TOP（1688/淘宝）的实测差异（2026-12-06 联调确认）：
 * - timestamp 必须是 **Unix 秒**（如 1796532988）；传 yyyy-MM-dd HH:mm:ss 会返回
 *   10001「公共参数错误:timestamp」；
 * - 签名 = UPPER(MD5(client_secret + sorted(k+v) + client_secret))；
 * - 业务参数平铺在顶层，没有嵌套 JSON；
 * - 搜索接口要求**已备案**的推广位 pid，缺失或未备案返回 60001。
 */
import { createHash } from 'node:crypto';
import type { MarketplaceProduct } from '@ktt/domain-catalog';
import { MarketplaceProviderError } from './errors.ts';

export type PddParamValue = string | number | boolean | undefined | null;

/** 过滤 sign/空值后按参数名 ASCII 升序，以 k+v 直接拼接（多多客规范）。 */
export function canonicalizePddParams(params: Record<string, PddParamValue>): string {
  return Object.keys(params)
    .filter((key) => key !== 'sign')
    .filter((key) => {
      const value = params[key];
      return value !== undefined && value !== null && value !== '';
    })
    .sort()
    .map((key) => key + String(params[key]))
    .join('');
}

/** 多多客签名：UPPER(MD5(secret + sorted(k+v) + secret))。 */
export function signPddParams(params: Record<string, PddParamValue>, clientSecret: string): string {
  const content = canonicalizePddParams(params);
  return createHash('md5').update(clientSecret + content + clientSecret, 'utf8').digest('hex').toUpperCase();
}

/** 多多客时间戳：Unix 秒（字符串）。这是与 TOP 最容易踩错的一处。 */
export function formatPddTimestamp(date: Date): string {
  return String(Math.floor(date.getTime() / 1000));
}

export interface BuildPddRequestInput {
  gatewayUrl: string;
  clientId: string;
  clientSecret: string;
  type: string;
  params?: Record<string, PddParamValue>;
  timestamp: Date;
}

export interface PddRequest {
  url: string;
  params: Record<string, string>;
}

/** 组装多多客请求（含签名）；返回值可直接交给 Transport。 */
export function buildPddRequest(input: BuildPddRequestInput): PddRequest {
  const base: Record<string, PddParamValue> = {
    type: input.type,
    client_id: input.clientId,
    timestamp: formatPddTimestamp(input.timestamp),
    data_type: 'JSON',
    ...(input.params ?? {}),
  };
  const sign = signPddParams(base, input.clientSecret);
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || value === null) continue;
    params[key] = String(value);
  }
  params.sign = sign;
  return { url: input.gatewayUrl, params };
}

export interface PddErrorNode {
  error_code?: string | number;
  error_msg?: string;
  sub_code?: string | number;
  sub_msg?: string;
  request_id?: string;
}

/** 限流类错误映射为 MARKETPLACE_RATE_LIMITED，其余（含 60001 未备案 pid）为 MARKETPLACE_RESPONSE_ERROR。 */
export function mapPddError(node: PddErrorNode, type: string): MarketplaceProviderError {
  const code = String(node.error_code ?? '');
  const subCode = String(node.sub_code ?? '');
  const message = String(node.sub_msg ?? node.error_msg ?? '多多客接口返回失败');
  const rateLimited =
    /rate|limit|flow|throttl|频繁|超出/i.test(subCode + message) || code === '70031' || code === '70032';
  if (rateLimited) {
    return new MarketplaceProviderError('MARKETPLACE_RATE_LIMITED', message, { type, code, sub_code: subCode });
  }
  return new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', message, { type, code, sub_code: subCode });
}

/** 解析多多客响应原文；error_response 或缺少成功节点一律抛错。 */
export function parsePddResponse(raw: string, type: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', '响应不是合法 JSON', {
      type,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', '响应不是 JSON 对象', { type });
  }
  const root = parsed as Record<string, unknown>;
  const errorNode = root.error_response;
  if (errorNode && typeof errorNode === 'object') {
    throw mapPddError(errorNode as PddErrorNode, type);
  }
  // 拼多多的成功节点名并非总能由方法名直接推导（如 pdd.ddk.goods.search → goods_search_response，
  // pdd.ddk.goods.pid.query → p_id_query_response）。先试精确键，再回退到任意 *_response 节点。
  const exactKey = type.replace(/\./g, '_') + '_response';
  const exact = root[exactKey];
  if (exact && typeof exact === 'object') {
    return exact as Record<string, unknown>;
  }
  for (const [key, value] of Object.entries(root)) {
    if (key === 'error_response') continue;
    if (key.endsWith('_response') && value && typeof value === 'object') {
      return value as Record<string, unknown>;
    }
  }
  throw new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', '响应缺少 ' + exactKey, { type });
}

function toNumberOrNull(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 归一化多多客商品节点：价格字段本身以「分」为单位，无需换算。 */
export function mapPddProduct(node: Record<string, unknown>, nowIso: string): MarketplaceProduct {
  const id = String(node.goods_id ?? '');
  const minFen = toNumberOrNull(node.min_group_price);
  const maxFen = toNumberOrNull(node.max_group_price) ?? minFen;
  return {
    sourcePlatform: 'pdd',
    sourceProductId: id,
    titleZh: String(node.goods_name ?? ''),
    sourceUrl: 'https://mobile.yangkeduo.com/goods.html?goods_id=' + encodeURIComponent(id),
    imageUrl: node.goods_thumbnail_url ? String(node.goods_thumbnail_url) : null,
    minPriceFen: minFen,
    maxPriceFen: maxFen,
    currency: 'CNY',
    sellerName: node.mall_name ? String(node.mall_name) : null,
    categoryCode: node.cat_id ? String(node.cat_id) : null,
    attributes: {
      salesTip: node.sales_tip ?? null,
      couponDiscountFen: toNumberOrNull(node.coupon_discount),
      hasCoupon: node.has_coupon ?? null,
    },
    // 多多客搜索不返回官方更新时间，用抓取时间作为水位。
    sourceUpdatedAt: nowIso,
  };
}
