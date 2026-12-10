/**
 * @ktt/adapters / marketplace / jd-protocol —— 京东联盟（JD Union）开放平台协议实现
 *
 * 协议要点：
 * - 网关固定 https://api.jd.com/routerjson，公共参数与业务参数同一层；
 * - 业务参数必须序列化为 JSON 字符串放进 360buy_param_json；
 * - timestamp 为 yyyy-MM-dd HH:mm:ss（与拼多多相反，京东认格式化时间）；
 * - 签名 = UPPER(MD5(app_secret + sorted(k+v) + app_secret))；
 * - 响应节点名是 「method 点替换为下划线 + _responce」（京东官方拼写如此，不是 response）；
 * - queryResult 是**字符串形式的 JSON**，需要二次解析。
 */
import { createHash } from 'node:crypto';
import type { MarketplaceProduct } from '@ktt/domain-catalog';
import { MarketplaceProviderError } from './errors.ts';

export type JdParamValue = string | number | boolean | undefined | null;

export function canonicalizeJdParams(params: Record<string, JdParamValue>): string {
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

export function signJdParams(params: Record<string, JdParamValue>, appSecret: string): string {
  const content = canonicalizeJdParams(params);
  return createHash('md5').update(appSecret + content + appSecret, 'utf8').digest('hex').toUpperCase();
}

/** 京东时间戳：yyyy-MM-dd HH:mm:ss（服务器本地墙钟时间）。 */
export function formatJdTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return (
    date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
  );
}

export interface BuildJdRequestInput {
  gatewayUrl: string;
  appKey: string;
  appSecret: string;
  method: string;
  /** 业务参数对象，会被 JSON.stringify 后放入 360buy_param_json。 */
  bizParams?: Record<string, unknown>;
  timestamp: Date;
  version?: string;
}

export interface JdRequest {
  url: string;
  params: Record<string, string>;
}

export function buildJdRequest(input: BuildJdRequestInput): JdRequest {
  const base: Record<string, JdParamValue> = {
    method: input.method,
    app_key: input.appKey,
    timestamp: formatJdTimestamp(input.timestamp),
    format: 'json',
    v: input.version ?? '1.0',
    sign_method: 'md5',
    ...(input.bizParams ? { '360buy_param_json': JSON.stringify(input.bizParams) } : {}),
  };
  const sign = signJdParams(base, input.appSecret);
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || value === null) continue;
    params[key] = String(value);
  }
  params.sign = sign;
  return { url: input.gatewayUrl, params };
}

export interface JdErrorNode {
  code?: string | number;
  message?: string;
  zh_desc?: string;
  en_desc?: string;
}

export function mapJdError(node: JdErrorNode, method: string): MarketplaceProviderError {
  const code = String(node.code ?? '');
  const message = String(node.zh_desc ?? node.message ?? node.en_desc ?? '京东联盟接口返回失败');
  const rateLimited = /rate|limit|flow|throttl|频繁|超出/i.test(message) || code === '10026' || code === '10027';
  if (rateLimited) {
    return new MarketplaceProviderError('MARKETPLACE_RATE_LIMITED', message, { method, code });
  }
  return new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', message, { method, code });
}

/** 解析京东响应：兼容 error_response 与「code != 0」两种失败形态。 */
export function parseJdResponse(raw: string, method: string): Record<string, unknown> {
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
    throw mapJdError(errorNode as JdErrorNode, method);
  }
  const responseKey = method.replace(/\./g, '_') + '_responce';
  const node = root[responseKey];
  if (!node || typeof node !== 'object') {
    throw new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', '响应缺少 ' + responseKey, { method });
  }
  return node as Record<string, unknown>;
}

/** 京东 queryResult 是字符串化 JSON，二次解析后取 data 数组。 */
export function parseJdQueryResult(node: Record<string, unknown>, method: string): Record<string, unknown> {
  const raw = node.queryResult;
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', '响应缺少 queryResult', { method });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new MarketplaceProviderError('MARKETPLACE_RESPONSE_ERROR', 'queryResult 不是合法 JSON', {
      method,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  const result = parsed as Record<string, unknown>;
  const code = String(result.code ?? '0');
  if (code !== '0' && code !== '200') {
    throw mapJdError({ code: result.code as string | number, message: String(result.message ?? '') }, method);
  }
  return result;
}

/** 解析整数计数（评价数等）；非法返回 null。 */
function toCount(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : null;
}

/** 解析百分比（好评率 0–100）；非法返回 null。 */
function toRate(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 && num <= 100 ? Math.round(num * 10) / 10 : null;
}

function toFen(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const yuan = Number(value);
  if (!Number.isFinite(yuan)) return null;
  return Math.round(yuan * 100);
}

/**
 * 归一化京东商品节点：priceInfo 里的价格单位是「元」，这里换算为「分」。
 *
 * 兼容两种官方返回形态（2026-12-08 实测）：
 * - goods.query / goods.bigfield：skuId + imgUrl + priceInfo.lowestPrice
 * - goods.jingfen.query（精选池）：itemId + imageInfo.imageList[].url + priceInfo.lowestCouponPrice
 *   —— 精选池的 itemId 是「商转」ID（字符串），不是数字 skuId，不能当作 SKU 用。
 */
export function mapJdProduct(node: Record<string, unknown>, nowIso: string): MarketplaceProduct {
  /**
   * 业务主键优先级：数字 skuId > spuid > itemId。
   * 精选池的 itemId 是「商转」ID，同一商品在不同批次/渠道会变，
   * 用它做唯一键会把同一商品存成多条（实测本地 3164 条里 934 组重复）。
   */
  const itemId = node.itemId ? String(node.itemId) : '';
  const spuid = node.spuid ? String(node.spuid) : '';
  const id = String(node.skuId ?? (spuid !== '' ? spuid : itemId));
  const priceInfo = (node.priceInfo ?? {}) as Record<string, unknown>;
  const minFen = toFen(priceInfo.lowestCouponPrice ?? priceInfo.lowestPrice ?? priceInfo.price);
  const maxFen = toFen(priceInfo.price) ?? minFen;

  const imageInfo = (node.imageInfo ?? {}) as Record<string, unknown>;
  const imageList = Array.isArray(imageInfo.imageList) ? (imageInfo.imageList as Record<string, unknown>[]) : [];
  const imageUrl = node.imgUrl ? String(node.imgUrl) : imageList.length > 0 ? String(imageList[0]?.url ?? '') || null : null;

  const categoryInfo = (node.categoryInfo ?? {}) as Record<string, unknown>;
  const shopInfo = (node.shopInfo ?? {}) as Record<string, unknown>;

  const rawUrl = node.materialUrl ? String(node.materialUrl) : '';
  const sourceUrl = rawUrl
    ? /^https?:\/\//.test(rawUrl) ? rawUrl : 'https://' + rawUrl
    : 'https://item.jd.com/' + encodeURIComponent(itemId !== '' ? itemId : id) + '.html';

  return {
    sourcePlatform: 'jd',
    sourceProductId: id,
    titleZh: String(node.skuName ?? ''),
    sourceUrl,
    imageUrl,
    minPriceFen: minFen,
    maxPriceFen: maxFen,
    currency: 'CNY',
    sellerName: node.shopName ? String(node.shopName) : shopInfo.shopName ? String(shopInfo.shopName) : null,
    categoryCode: node.cid1 ? String(node.cid1) : categoryInfo.cid1 ? String(categoryInfo.cid1) : null,
    attributes: {
      // 京东联盟 bigfield.query 需要「商转 itemId」，与 skuid/spuid 不同，必须单独保存。
      jdItemId: itemId !== '' ? itemId : null,
      commissionInfo: node.commissionInfo ?? null,
      inOrderCount30Days: node.inOrderCount30Days ?? null,
      categoryInfo: node.categoryInfo ?? null,
      isHot: node.isHot ?? null,
      // 图集：联盟 imageInfo.imageList（最多 8 张），详情页轮播直接使用。
      gallery: imageList
        .map((item) => String(item.url ?? ''))
        .filter((url) => url.length > 0)
        .slice(0, 8),
      // 评价数 / 好评率：联盟只给聚合值，给不到评论文本。
      comments: toCount(node.comments),
      goodCommentsShare: toRate(node.goodCommentsShare),
      brandName: node.brandName ? String(node.brandName) : null,
    },
    sourceUpdatedAt: nowIso,
  };
}
