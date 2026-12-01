/**
 * @ktt/h5 / lib / api —— §7.1 统一信封的轻量客户端。
 *
 * 默认走同源相对路径（预览/生产由静态服务器或网关反向代理 /api/v1 → Fastify），
 * 可用 VITE_API_BASE_URL 覆盖；统一 credentials=same-origin 以携带 kt_vid。
 */
import type { Locale } from '@ktt/i18n';

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

export interface ApiEnvelope<T> {
  data: T;
  meta: { requestId: string };
}

export interface ApiErrorBody {
  error: { code: string; message: string; details: Record<string, unknown>; requestId: string };
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, status: number, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

let sessionReady: Promise<void> | null = null;

/** 建立/复用匿名访客会话（§7.3 POST /sessions/anonymous，下发 kt_vid）。 */
export async function ensureAnonymousSession(locale: Locale): Promise<void> {
  if (sessionReady) return sessionReady;
  sessionReady = (async () => {
    await apiFetch('/sessions/anonymous', {
      method: 'POST',
      body: { locale, channel: 'h5' },
    });
  })().catch((error: unknown) => {
    sessionReady = null;
    throw error;
  });
  return sessionReady;
}

/** 清掉会话缓存：收到 401 说明当前 kt_vid 已失效，必须允许重新建立。 */
export function invalidateAnonymousSession(): void {
  sessionReady = null;
}

/** 重建会话时用的 locale：只影响后端兜底文案，取不到就用 zh-CN。 */
function sessionRecoveryLocale(): Locale {
  try {
    const saved = globalThis.localStorage?.getItem('ktt.locale');
    if (saved === 'zh-CN' || saved === 'ru-RU' || saved === 'kk-KZ') return saved;
  } catch {
    // localStorage 不可用（隐私模式）时退回默认值
  }
  return 'zh-CN';
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  formData?: FormData;
  /** 导航线索 best-effort 写入：允许页面跳转后请求继续（fetch keepalive）。 */
  keepalive?: boolean;
  /** 中止信号：轮询/页面卸载时取消在途请求，避免乱序覆盖与泄漏。 */
  signal?: AbortSignal;
}

export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>(path, options, true);
}

/**
 * 统一请求。allowSessionRecovery=true 时，遇到 401 KTT_1001（访客会话缺失/过期）
 * 会自动建一次会话并重试一次。
 *
 * 背景：此前「建立访客会话」靠每个页面自己记得调 ensureAnonymousSession，
 * 住宿页漏了这一步，导致查询正常、下单直接 401 且用户看不到提示。
 * 把兜底放到请求层，页面就不必再关心这件事。
 *
 * 只重试一次（防死循环）；/sessions/anonymous 自身不参与（防递归）。
 */
async function request<T>(path: string, options: RequestOptions, allowSessionRecovery: boolean): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...(options.headers ?? {}) };
  let body: BodyInit | undefined;
  if (options.formData) {
    body = options.formData;
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  let response: Response;
  try {
    response = await fetch(API_BASE_URL + '/api/v1' + path, {
      method: options.method ?? 'GET',
      headers,
      credentials: 'same-origin',
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.keepalive ? { keepalive: true } : {}),
      ...(body !== undefined ? { body } : {}),
    });
  } catch {
    throw new ApiError('NETWORK', 'network_error', 0);
  }
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const errorBody = parsed as ApiErrorBody | null;
    const error = errorBody?.error;
    const code = error?.code ?? 'KTT_9000';
    if (
      allowSessionRecovery &&
      response.status === 401 &&
      code === 'KTT_1001' &&
      !path.startsWith('/sessions/anonymous')
    ) {
      invalidateAnonymousSession();
      let recovered = false;
      try {
        await ensureAnonymousSession(sessionRecoveryLocale());
        recovered = true;
      } catch {
        recovered = false;
      }
      if (recovered) {
        // 重试一次；若仍失败，让重试自身的错误向上抛（比原始 401 更有信息量）。
        return request<T>(path, options, false);
      }
    }
    throw new ApiError(code, error?.message ?? 'request_failed', response.status, error?.details ?? {});
  }
  return (parsed as ApiEnvelope<T> | null)?.data as T;
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'ktt-' + String(Date.now()) + '-' + Math.random().toString(16).slice(2, 14);
}

export function newClientMessageId(): string {
  return newIdempotencyKey();
}

/* ── §7.3 响应类型（与 packages/contracts/public 对齐的最小子集）─────────────── */

export interface ConversationCreateData {
  conversationId: string;
  state: 'listening';
}

export interface Choice {
  choiceId: string;
  kind: 'hotel' | 'shopping_quote' | 'merchant';
  title: string;
  subtitle: string | null;
  priceFen: number | null;
  reason: 'normal' | 'insufficient_supply';
  /** §7.3 地图位置：仅商家类候选（hotel / merchant）且坐标有效时填充；坐标按 GCJ-02 解释。 */
  location: MerchantLocation | null;
  /** 商家类候选的商家 id（导航线索 POST /leads 需要）；非商家候选为 null。 */
  merchantId?: string | null;
  /** 商品类候选（product / shopping_quote）的商品 id；点击直接跳商品详情页。 */
  productId?: string | null;
}

/** §7.3 地图位置（坐标按 GCJ-02 解释，不做静默转换）。 */
export interface MerchantLocation {
  latitude: number;
  longitude: number;
  addressText: string | null;
}

/** 后端返回的 Need 交接（非敏感预填条件）。 */
export interface NeedHandoff {
  kind: 'discover' | 'purchase' | 'stay' | 'ride';
  path: '/stay' | '/shop' | '/ride';
  query: Record<string, string>;
}

export interface NeedDraftSummary {
  needId: string;
  kind: 'discover' | 'purchase' | 'stay' | 'ride';
  stage: string;
  version: number;
}

export interface ConversationMessageData {
  assistantMessage: { messageId: string; text: string; locale: Locale; createdAt: string };
  state: string;
  intent: string | null;
  missingSlots: string[];
  choices: Choice[];
  fallback: boolean;
  degraded?: boolean;
  requiresTranscriptConfirmation?: boolean;
  /** AI-Native：Need 草稿（对话只产出草稿，不建单）。 */
  need?: NeedDraftSummary | null;
  /** 非敏感预填交接；页面只预填，不自动提交。 */
  handoff?: NeedHandoff | null;
}

export interface ShoppingRequestListItem {
  requestId: string;
  requestNo: string;
  /** 已建单时非空，可直接跳订单详情。 */
  orderId?: string | null;
  status: string;
  summary: string;
  budgetMaxFen: number | null;
  conversationId: string | null;
  createdAt: string;
}

export interface VoiceTranscriptionData {
  audioAssetId: string;
  text: string;
  confidence: number;
  requiresConfirmation?: boolean;
  /** 语音 Provider 模式（none/stub/real/dashscope）；stub 时为桩，UI 不得当作真实转写。 */
  provider?: string;
  /** ASR 不可用时的显式错误码（KTT_2601）。 */
  code?: string;
  fallback?: { notice: string; shortcuts: string[]; reason?: string } | null;
}

export interface HotelChoice {
  merchantId: string;
  merchantName: string;
  roomTypeId: string;
  roomTypeName: string;
  nightlyPriceFen: number;
  roomAmountFen: number;
  depositFen: number;
  availableRooms: number;
  capacity: number;
  bedType: string | null;
  distanceMeters: number | null;
  supportsKazakh: boolean;
  supportsRussian: boolean;
  parkingTags: string[];
  /** §7.3 地图位置：同一酒店多个房型共享同一商家位置。 */
  location: MerchantLocation | null;
  // ── 重构 v2：列表展示增强（服务端已返回，缺省时前端自行降级）──────────
  coverUrl?: string | null;
  nameZh?: string;
  nameRu?: string | null;
  nameKk?: string | null;
  distanceBasis?: 'user' | 'port' | 'unknown';
  availabilityLabel?: string;
  hasBreakfast?: boolean;
  priceSnapshotAsOf?: string;
}

export interface HotelOrder {
  orderId: string;
  orderNo: string;
  merchantId: string;
  roomTypeId: string;
  checkIn: string;
  checkOut: string;
  guestCount: number;
  roomCount: number;
  nightlyPriceFen: number;
  roomAmountFen: number;
  depositFen: number;
  commissionFen: number;
  totalPayableFen: number;
  status: string;
  holdExpiresAt: string | null;
  version: number;
  createdAt: string;
}

export interface HotelOrderGetData {
  order: HotelOrder;
  payment: { paymentNo: string; status: string; amountFen: number; paidAt: string | null } | null;
  splits: Array<{ recipientType: string; amountFen: number; status: string }>;
}
