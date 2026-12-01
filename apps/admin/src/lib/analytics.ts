/**
 * @ktt/admin / lib / analytics —— 后台埋点客户端（ARCH_SPEC §7.3 POST /events/batch / Task 23）。
 *
 * 携带员工 Bearer Token，服务端按上下文推导 channel=admin_assist；失败静默丢弃，不阻断业务。
 */
import { API_BASE_URL } from './api.ts';
import { getAccessToken } from './session.ts';

export const ADMIN_ANALYTICS_EVENT = {
  dashboardViewed: 'admin_dashboard_viewed',
  merchantDashboardViewed: 'merchant_dashboard_viewed',
  dispatchAccepted: 'dispatch_accepted',
} as const;

interface QueuedEvent {
  eventId: string;
  sessionId: string;
  eventName: string;
  occurredAt: string;
  merchantId?: string;
  businessOrderId?: string;
  properties?: Record<string, unknown>;
}

const EVENTS_PATH = '/api/v1/events/batch';
const FLUSH_THRESHOLD = 10;
const FLUSH_INTERVAL_MS = 8000;
const SESSION_KEY = 'ktt_admin_analytics_session';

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

function session(): string {
  try {
    const existing = globalThis.sessionStorage?.getItem(SESSION_KEY);
    if (existing) return existing;
  } catch {
    /* ignore */
  }
  const created = uuid();
  try {
    globalThis.sessionStorage?.setItem(SESSION_KEY, created);
  } catch {
    /* ignore */
  }
  return created;
}

export function track(eventName: string, properties?: Record<string, unknown>): void {
  if (!getAccessToken()) return;
  queue.push({
    eventId: uuid(),
    sessionId: session(),
    eventName,
    occurredAt: new Date().toISOString(),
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

export async function flushAnalytics(): Promise<void> {
  if (inFlight || queue.length === 0) return;
  const token = getAccessToken();
  if (!token) return;
  const batch = queue.slice(0, 50);
  queue = queue.slice(batch.length);
  inFlight = true;
  try {
    await fetch(API_BASE_URL + EVENTS_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + token },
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
}
