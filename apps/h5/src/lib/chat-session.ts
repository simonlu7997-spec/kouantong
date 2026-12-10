/**
 * @ktt/h5 / lib / chat-session —— 小二哥会话的跨页面/跨 WebView 记忆。
 *
 * 背景：ChatPage 卸载后会话 id 会丢，回到聊天页会新建空会话；App（WebView 外壳）
 * 切换 Tab 时可能重建 WebView，sessionStorage 会随之清空，因此用 localStorage。
 *
 * 除会话 id 外还记住**最近一次推荐候选**（choices）：用户点进商品详情再返回时，
 * 除了消息历史，下面那几张推荐卡也必须回来，否则等于"搜索白做了"。
 *
 * 边界：只存会话 id、语言、候选快照与写入时间；不存消息正文，也不含 PII。
 * 有效期 24 小时，过期自动回落新会话。
 */

import type { Choice } from './api.ts';

export const CHAT_SESSION_KEY = '***';
/** 记忆有效期：24 小时。超过则视为过期，回落到新会话。 */
export const CHAT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export interface StoredChatSession {
  conversationId: string;
  locale: string;
  /** 最近一次推荐候选；用于返回聊天页时恢复推荐卡。 */
  choices?: Choice[];
}

interface StoredShape extends StoredChatSession {
  savedAt: number;
}

export interface SaveChatSessionOptions {
  choices?: Choice[];
  now?: number;
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function sanitizeChoices(raw: unknown): Choice[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is Choice => item !== null && typeof item === 'object').slice(0, 3);
}

export function loadChatSession(locale: string, now: number = Date.now()): StoredChatSession | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(CHAT_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredShape>;
    const id = typeof parsed.conversationId === 'string' ? parsed.conversationId.trim() : '';
    if (id.length === 0) return null;
    const savedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : 0;
    if (savedAt <= 0 || now - savedAt > CHAT_SESSION_TTL_MS) {
      store.removeItem(CHAT_SESSION_KEY);
      return null;
    }
    const storedLocale = typeof parsed.locale === 'string' ? parsed.locale : '';
    const choices = sanitizeChoices(parsed.choices);
    return {
      conversationId: id,
      locale: storedLocale || locale,
      ...(choices.length > 0 ? { choices } : {}),
    };
  } catch {
    return null;
  }
}

export function saveChatSession(
  locale: string,
  conversationId: string,
  options: SaveChatSessionOptions = {},
): void {
  const store = storage();
  if (!store) return;
  const id = conversationId.trim();
  if (id.length === 0) return;
  const choices = sanitizeChoices(options.choices);
  const payload: StoredShape = {
    conversationId: id,
    locale,
    savedAt: options.now ?? Date.now(),
    ...(choices.length > 0 ? { choices } : {}),
  };
  try {
    store.setItem(CHAT_SESSION_KEY, JSON.stringify(payload));
  } catch {
    // 隐私模式/配额满：静默降级，不影响聊天。
  }
}

export function clearChatSession(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(CHAT_SESSION_KEY);
  } catch {
    // 同上，静默降级。
  }
}
