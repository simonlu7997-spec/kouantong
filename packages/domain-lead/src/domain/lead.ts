/**
 * @ktt/domain-lead / domain / lead —— 有效线索判定与电话/导航动作 URL（ARCH_SPEC §8 / §7.3）。
 *
 * 首版口径（§8「电话有效线索需要虚拟号能力」）：点击线索 effective 为空；
 * 一旦接入国内虚拟号并回传通话时长，则以 ≥30 秒判为有效。导航线索同样在有停留时长后判定。
 */
import type { LeadType, MerchantRecord } from '../ports/index.ts';

/** 有效线索的判定阈值（秒）。 */
export const EFFECTIVE_LEAD_MIN_SECONDS = 30;

export type EffectiveInput = { leadType: LeadType; durationSeconds?: number | null };

/**
 * effective 判定：
 * - 未提供时长（首版点击线索）→ null（未知），看板区分「点击线索」与「有效线索」；
 * - 提供时长 → durationSeconds >= 30。
 */
export function determineEffective(input: EffectiveInput): boolean | null {
  if (input.durationSeconds === undefined || input.durationSeconds === null) return null;
  return input.durationSeconds >= EFFECTIVE_LEAD_MIN_SECONDS;
}

/**
 * 允许由客户端覆盖动作 URL 的站点白名单（P2-16）。
 * 客户端传入的 deepLink 只能是这些站点上的 https 链接；
 * 其余（file:、自定义 scheme、任意域名）一律丢弃并回落到服务端生成的 tel:/geo:。
 */
export const ALLOWED_ACTION_URL_HOSTS: ReadonlySet<string> = new Set([
  'kouantong.pect-dapp.io',
  'admin.pect-dapp.io',
  'bianxiaoer.net',
  'www.bianxiaoer.net',
]);

/**
 * 校验客户端提供的 deepLink（P2-16）：只接受白名单域名的 https 链接。
 * 解析失败、协议不符或域名不在白名单一律返回 null（不抛错，避免影响主流程）。
 */
export function sanitizeClientDeepLink(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (!ALLOWED_ACTION_URL_HOSTS.has(url.hostname.toLowerCase())) return null;
  // 禁止携带内嵌凭据（https://user:pass@host/...）。
  if (url.username.length > 0 || url.password.length > 0) return null;
  return url.toString();
}

/**
 * 线索 metadata 白名单（P1-3）。
 *
 * 旧实现 metadata 是任意 JSON，客户端可写入手机号、原始对话、完整地址、令牌或坐标，
 * 且这些值会永久留在 leads.metadata。现在按 leadType 只允许少量展示相关键，
 * 未知键一律拒绝；导航线索不再接受客户端坐标（服务端用商家坐标生成 geo:）。
 */
export const LEAD_METADATA_ALLOWED_KEYS: Readonly<Record<LeadType, ReadonlySet<string>>> = {
  phone: new Set(['phone', 'deepLink']),
  navigation: new Set(['provider', 'destinationName', 'deepLink']),
  detail_view: new Set(['source', 'deepLink']),
  promotion_click: new Set(['promotionId', 'deepLink']),
};

/** 明确的敏感键：即使出现在白名单外也要给出可读错误（便于前端排查）。 */
const SENSITIVE_METADATA_KEY_PATTERN = /(phone|mobile|idcard|id_card|card|bank|token|secret|lat|lng|longitude|latitude|coord|address|rawtext|raw_text)/i;

export class LeadMetadataError extends Error {
  readonly unknownKeys: string[];
  readonly sensitiveKeys: string[];
  constructor(unknownKeys: string[], sensitiveKeys: string[]) {
    super('lead metadata 包含不允许的字段');
    this.name = 'LeadMetadataError';
    this.unknownKeys = unknownKeys;
    this.sensitiveKeys = sensitiveKeys;
  }
}

/**
 * 校验并裁剪线索 metadata：只保留该 leadType 白名单内的键。
 * 未知键或敏感键存在时抛错（由调用方映射为 KTT_1000），不做静默丢弃，
 * 避免前端以为写入了但实际没生效。
 */
export function sanitizeLeadMetadata(input: {
  leadType: LeadType;
  metadata: Record<string, unknown> | undefined;
}): Record<string, unknown> {
  const metadata = input.metadata ?? {};
  const allowed = LEAD_METADATA_ALLOWED_KEYS[input.leadType];
  const unknownKeys: string[] = [];
  const sensitiveKeys: string[] = [];
  for (const key of Object.keys(metadata)) {
    if (SENSITIVE_METADATA_KEY_PATTERN.test(key) && !allowed.has(key)) {
      sensitiveKeys.push(key);
      continue;
    }
    if (!allowed.has(key)) unknownKeys.push(key);
  }
  if (unknownKeys.length > 0 || sensitiveKeys.length > 0) {
    throw new LeadMetadataError(unknownKeys, sensitiveKeys);
  }
  const cleaned: Record<string, unknown> = {};
  for (const key of Object.keys(metadata)) {
    const value = metadata[key];
    if (typeof value === 'string' && value.length > 500) {
      throw new LeadMetadataError([], []);
    }
    cleaned[key] = value;
  }
  return cleaned;
}

/**
 * 动作 URL：
 * - phone：metadata.deepLink（白名单校验通过）优先；否则 metadata.phone → tel:；
 * - navigation：有经纬度则 geo:lat,lng（可复制/系统导航）；否则 null。
 * 不引入境外地图 SDK（§2.5）。
 */
export function buildActionUrl(input: {
  leadType: LeadType;
  merchant: Pick<MerchantRecord, 'longitude' | 'latitude'>;
  metadata: Record<string, unknown>;
}): string | null {
  const deepLink = sanitizeClientDeepLink(input.metadata.deepLink);
  if (deepLink !== null) return deepLink;
  if (input.leadType === 'phone') {
    const phone = input.metadata.phone;
    if (typeof phone === 'string' && phone.trim().length > 0) return 'tel:' + phone.trim();
    return null;
  }
  if (input.leadType === 'navigation') {
    if (input.merchant.latitude !== null && input.merchant.longitude !== null) {
      return 'geo:' + input.merchant.latitude + ',' + input.merchant.longitude;
    }
    return null;
  }
  return null;
}

/** business_hours 结构化 JSON：无法判定返回 null（不视为营业中）。 */
export function computeOpenNow(businessHours: Record<string, unknown>): boolean | null {
  const value = businessHours.openNow;
  if (typeof value === 'boolean') return value;
  return null;
}

const EARTH_RADIUS_M = 6371000;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** 球面距离（米），与 @ktt/domain-merchant 的口径一致。 */
export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a)));
}
