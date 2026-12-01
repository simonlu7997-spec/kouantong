/**
 * @ktt/h5 / lib / analytics —— 轻量埋点客户端（ARCH_SPEC §7.3 POST /events/batch / Task 23）。
 *
 * 约定：
 * - 批量上报（阈值/定时/离开页面触发），失败静默丢弃，绝不阻断核心旅程；
 * - 只上报非敏感字段；服务端仍会二次净化（§2.4）；
 * - sessionId 优先复用会话 id（conversationId），使「对话 → 候选 → 下单」可在同一 session 聚合成漏斗。
 */
import type { Locale } from '@ktt/i18n';
import { API_BASE_URL } from './api.ts';

/** 受控事件名（与 @ktt/domain-analytics ANALYTICS_EVENT_NAMES 对齐）。 */
export const H5_ANALYTICS_EVENT = {
  sessionStarted: 'session_started',
  conversationStarted: 'conversation_started',
  intentIdentified: 'intent_identified',
  candidatesPresented: 'candidates_presented',
  choiceSelected: 'choice_selected',
  orderCreated: 'order_created',
  merchantResultViewed: 'merchant_result_viewed',
  promotionClicked: 'promotion_click',
  promotionViewed: 'promotion_view',
  // AI-Native Need 编排（Phase 3）：属性只允许 needId/kind/source/latencyMs 等非 PII 字段
  needCreated: 'need_created',
  needKindCorrected: 'need_kind_corrected',
  needSlotCorrected: 'need_slot_corrected',
  needConfirmed: 'need_confirmed',
  needHandedOff: 'need_handed_off',
  handoffOpened: 'handoff_opened',
  businessActionStarted: 'business_action_started',
  businessActionUncertain: 'business_action_uncertain',
  businessActionResolved: 'business_action_resolved',
  needExpired: 'need_expired',
  previewEmpty: 'preview_empty',
} as const;

interface QueuedEvent {
  eventId: string;
  sessionId: string;
  eventName: string;
  occurredAt: string;
  locale?: Locale;
  merchantId?: string;
  businessOrderId?: string;
  properties?: Record<string, unknown>;
}

const EVENTS_PATH = '/api/v1/events/batch';
const FLUSH_THRESHOLD = 10;
const FLUSH_INTERVAL_MS = 8000;
const SESSION_KEY = 'ktt_analytics_session';

let locale: Locale = 'zh-CN';
let sessionId: string | null = null;
let queue: QueuedEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight = false;

function uuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const rand = (Math.random() * 16) | 0;
    const value = char === 'x' ? rand : (rand & 0x3) | 0x8;
    return value.toString(16);
  });
}

function storage(): Storage | null {
  try {
    return typeof globalThis.sessionStorage === 'undefined' ? null : globalThis.sessionStorage;
  } catch {
    return null;
  }
}

function session(): string {
  if (sessionId) return sessionId;
  const store = storage();
  const existing = store?.getItem(SESSION_KEY);
  if (existing) {
    sessionId = existing;
    return existing;
  }
  const created = uuid();
  setAnalyticsSession(created);
  return created;
}

/** 会话建立/切换时更新埋点会话（传 conversationId 使漏斗归并到同一 session）。 */
export function setAnalyticsSession(id: string): void {
  sessionId = id;
  try {
    storage()?.setItem(SESSION_KEY, id);
  } catch {
    /* 隐私模式下忽略 */
  }
}

export function configureAnalyticsLocale(next: Locale): void {
  locale = next;
}

/** 记录事件；入队并在阈值/定时/离开页面时批量上报。 */
export function track(eventName: string, properties?: Record<string, unknown>): void {
  queue.push({
    eventId: uuid(),
    sessionId: session(),
    eventName,
    occurredAt: new Date().toISOString(),
    locale,
    ...(properties !== undefined ? { properties } : {}),
  });
  if (queue.length >= FLUSH_THRESHOLD) {
    void flushAnalytics();
    return;
  }
  scheduleFlush();
}

function scheduleFlush(): void {
  if (timer !== null || queue.length === 0) return;
  timer = setTimeout(() => {
    timer = null;
    void flushAnalytics();
  }, FLUSH_INTERVAL_MS);
}

/** 批量上报；失败静默丢弃（不阻断业务），成功后再排空剩余队列。 */
export async function flushAnalytics(): Promise<void> {
  if (inFlight || queue.length === 0) return;
  const batch = queue.slice(0, 50);
  queue = queue.slice(batch.length);
  inFlight = true;
  try {
    await fetch(API_BASE_URL + EVENTS_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      keepalive: true,
      body: JSON.stringify({ events: batch }),
    });
  } catch {
    /* 埋点失败不影响业务 */
  } finally {
    inFlight = false;
    if (queue.length > 0) scheduleFlush();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    void flushAnalytics();
  });
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushAnalytics();
  });
}
