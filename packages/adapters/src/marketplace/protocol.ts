/**
 * @ktt/adapters / marketplace / protocol —— 1688/淘宝开放平台协议实现
 * （TOP 兼容协议：签名、请求组装、响应解析、错误映射、分页与增量游标）
 *
 * 说明（ARCH_SPEC §2.5 / §7.8）：真实网络调用经可注入 Transport；
 * 本文件只做纯函数式的协议编解码，便于契约测试逐条验证。
 */
import { createHash, createHmac } from 'node:crypto';
import type { MarketplaceProduct, SourcePlatform } from '@ktt/domain-catalog';
import { MarketplaceProviderError } from './errors.ts';

export type TopSignMethod = 'md5' | 'hmac-sha256';
export type TopParamValue = string | number | boolean | undefined | null;

/** 过滤 sign/空值并按参数名 ASCII 升序，以 k+v 直接拼接（TOP 规范）。 */
export function canonicalizeTopParams(params: Record<string, TopParamValue>): string {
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

/** TOP 签名：md5 = MD5(secret + sorted(k+v) + secret)；hmac-sha256 = HmacSHA256(sorted(k+v), secret)。 */
export function signTopParams(
  params: Record<string, TopParamValue>,
  appSecret: string,
  method: TopSignMethod = 'md5',
): string {
  const content = canonicalizeTopParams(params);
  if (method === 'hmac-sha256') {
    return createHmac('sha256', appSecret).update(content, 'utf8').digest('hex').toUpperCase();
  }
  return createHash('md5').update(appSecret + content + appSecret, 'utf8').digest('hex').toUpperCase();
}

export interface BuildTopRequestInput {
  gatewayUrl: string;
  appKey: string;
  appSecret: string;
  method: string;
  params?: Record<string, TopParamValue>;
  timestamp: Date;
  signMethod?: TopSignMethod;
  version?: string;
}

export interface TopRequest {
  url: string;
  params: Record<string, string>;
}

/** 组装 TOP 请求（含签名）；返回值可直接交给 Transport。 */
export function buildTopRequest(input: BuildTopRequestInput): TopRequest {
  const base: Record<string, TopParamValue> = {
    method: input.method,
    app_key: input.appKey,
    timestamp: formatTopTimestamp(input.timestamp),
    format: 'json',
    v: input.version ?? '2.0',
    sign_method: input.signMethod ?? 'md5',
    ...(input.params ?? {}),
  };
  const sign = signTopParams(base, input.appSecret, input.signMethod ?? 'md5');
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || value === null) continue;
    params[key] = String(value);
  }
  params.sign = sign;
  return { url: input.gatewayUrl, params };
}

/** TOP 时间戳格式：yyyy-MM-dd HH:mm:ss（本地时区的墙钟时间，与开放平台一致）。 */
export function formatTopTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes()) +
    ':' +
    pad(date.getSeconds())
  );
}

export interface TopErrorNode {
  code?: string | number;
  msg?: string;
  sub_code?: string;
  sub_msg?: string;
}

/** 错误映射：限流类子错误码映射为 MARKETPLACE_RATE_LIMITED，其余为 MARKETPLACE_RESPONSE_ERROR。 */
export function mapTopError(node: TopErrorNode, method: string): MarketplaceProviderError {
  const subCode = String(node.sub_code ?? '');
  const code = String(node.code ?? '');
  const message = String(node.sub_msg ?? node.msg ?? 'TOP 接口返回失败');
  const rateLimited =
    /rate|limit|flow|throttl|overcall|ban/i.test(subCode) || code === '11' || code === '12' || code === '15';
  if (rateLimited) {
    return new MarketplaceProviderError('MARKETPLACE_RATE_LIMITED', message, { method, code, sub_code: subCode });
  }
  return new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', message, { method, code, sub_code: subCode });
}

/** 解析 TOP 响应原文；error_response 或非成功节点一律抛错。 */
export function parseTopResponse(raw: string, method: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', '响应不是合法 JSON', {
      method,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', '响应不是 JSON 对象', { method });
  }
  const root = parsed as Record<string, unknown>;
  const errorNode = root.error_response;
  if (errorNode && typeof errorNode === 'object') {
    throw mapTopError(errorNode as TopErrorNode, method);
  }
  const responseKey = method.replace(/\./g, '_') + '_response';
  const node = root[responseKey];
  if (!node || typeof node !== 'object') {
    throw new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', '响应缺少 ' + responseKey, { method });
  }
  return node as Record<string, unknown>;
}

// ── 分页与增量游标 ────────────────────────────────────────────────────────

export interface MarketplaceCursor {
  /** 增量水位：ISO 8601 时间字符串；null = 从最初开始。 */
  watermark: string | null;
  pageNo: number;
}

export function encodeCursor(cursor: MarketplaceCursor): string {
  return 'w=' + (cursor.watermark ?? '') + ';p=' + String(cursor.pageNo);
}

export function decodeCursor(value?: string | null): MarketplaceCursor {
  if (!value) return { watermark: null, pageNo: 1 };
  const match = /^w=([^;]*);p=(\d+)$/.exec(value.trim());
  if (!match) {
    throw new MarketplaceProviderError('MARKETPLACE_CURSOR_INVALID', '同步游标格式非法', { cursor: value });
  }
  const watermark = match[1] ?? '';
  const pageNo = Number(match[2]);
  if (!Number.isInteger(pageNo) || pageNo < 1) {
    throw new MarketplaceProviderError('MARKETPLACE_CURSOR_INVALID', '同步游标页码非法', { cursor: value });
  }
  return { watermark: watermark === '' ? null : watermark, pageNo };
}

export interface TopPage {
  items: MarketplaceProduct[];
  cursor: string | null;
}

/** 从 TOP 分页节点解析商品并生成下一页游标；末页时水位推进到本页最大 modified。 */
export function parseTopPage(
  node: Record<string, unknown>,
  options: { platform: SourcePlatform; watermark: string | null; pageNo: number; pageSize: number },
): TopPage {
  const rawItems = extractItems(node);
  const items = rawItems.map((entry) => mapTopProductNode(entry, options.platform));
  const total = toNumber(node.total_results);
  const pageNo = toNumber(node.page_no) ?? options.pageNo;
  const pageSize = toNumber(node.page_size) ?? options.pageSize;
  const hasMore =
    total !== null ? pageNo * pageSize < total : rawItems.length >= pageSize;
  if (hasMore) {
    return { items, cursor: encodeCursor({ watermark: options.watermark, pageNo: pageNo + 1 }) };
  }
  const maxModified = items
    .map((item) => item.sourceUpdatedAt ?? '')
    .filter((value) => value !== '')
    .sort()
    .pop();
  const nextWatermark = maxModified ?? options.watermark;
  return { items, cursor: encodeCursor({ watermark: nextWatermark, pageNo: 1 }) };
}

function extractItems(node: Record<string, unknown>): Record<string, unknown>[] {
  const candidates = [node.items, node.item_list, node.result, node.products];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate as Record<string, unknown>[];
    if (candidate && typeof candidate === 'object') {
      const inner = candidate as Record<string, unknown>;
      for (const key of ['item', 'product', 'items']) {
        const list = inner[key];
        if (Array.isArray(list)) return list as Record<string, unknown>[];
      }
    }
  }
  return [];
}

/** 归一化官方商品节点：兼容 TOP 常见字段名（num_iid / product_id / item_id 等）。 */
export function mapTopProductNode(node: Record<string, unknown>, platform: SourcePlatform): MarketplaceProduct {
  const sourceProductId = firstString(node.num_iid, node.product_id, node.item_id, node.offer_id, node.id);
  const titleZh = firstString(node.title, node.subject, node.name);
  const sourceUrl = firstString(node.detail_url, node.item_url, node.product_url, node.url);
  if (!sourceProductId || !titleZh || !sourceUrl) {
    throw new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', '商品节点缺少必填字段', {
      sourceProductId,
      titleZh,
      sourceUrl,
    });
  }
  const minPriceFen = firstMoneyFen(node.price, node.min_price, node.price_min);
  const maxPriceFenRaw = firstMoneyFen(node.max_price, node.price_max);
  return {
    sourcePlatform: platform,
    sourceProductId,
    titleZh,
    sourceUrl,
    imageUrl: firstString(node.pic_url, node.image_url, node.main_image) ?? null,
    minPriceFen,
    maxPriceFen: maxPriceFenRaw ?? minPriceFen,
    currency: firstString(node.currency) ?? 'CNY',
    sellerName: firstString(node.seller_nick, node.seller_name, node.nick) ?? null,
    categoryCode: firstString(node.category_code, node.cid, node.cat_id) ?? null,
    attributes: { raw: node },
    sourceUpdatedAt: toIsoString(node.modified, node.updated_at, node.source_updated_at),
  };
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** 金额字符串（元）-> 分；无法解析时返回 null，绝不猜测。 */
export function moneyToFen(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 100);
  if (typeof value === 'string') {
    const match = /^\s*(\d+)(?:\.(\d{1,2}))?\s*$/.exec(value);
    if (match) {
      const whole = Number(match[1]);
      const fraction = (match[2] ?? '').padEnd(2, '0');
      return whole * 100 + Number(fraction);
    }
  }
  return null;
}

function firstMoneyFen(...values: unknown[]): number | null {
  for (const value of values) {
    const fen = moneyToFen(value);
    if (fen !== null) return fen;
  }
  return null;
}

function toIsoString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
      return value.trim();
    }
    if (value instanceof Date) return value.toISOString();
  }
  return null;
}
