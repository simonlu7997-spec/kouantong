/**
 * @ktt/h5 / lib / chat-session —— 小二哥会话的跨页面/跨 WebView 记忆。
 *
 * 背景：ChatPage 卸载后会话 id 会丢，回到聊天页会新建空会话。
 * App（WebView 外壳）切换 Tab 时可能重建 WebView，sessionStorage 会随之清空，
 * 因此改用 localStorage 并加 24 小时有效期：既能在 App 内保持，也不会永久记住过期会话。
 *
 * 边界：只存会话 id、语言与写入时间，不存消息正文，也不含任何 PII。
 */

export const CHAT_SESSION_KEY = 'ktt.chat.session.v1';
/** 记忆有效期：24 小时。超过则视为过期，回落到新会话。 */
export const CHAT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export interface StoredChatSession {
  conversationId: string;
  locale: string;
}

interface StoredShape extends StoredChatSession {
  savedAt: number;
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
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
    // 无时间戳（旧版本写入）或已过期：不再使用。
    if (savedAt <= 0 || now - savedAt > CHAT_SESSION_TTL_MS) {
      store.removeItem(CHAT_SESSION_KEY);
      return null;
    }
    const storedLocale = typeof parsed.locale === 'string' ? parsed.locale : '';
    return { conversationId: id, locale: storedLocale || locale };
  } catch {
    return null;
  }
}

export function saveChatSession(locale: string, conversationId: string, now: number = Date.now()): void {
  const store = storage();
  if (!store) return;
  const id = conversationId.trim();
  if (id.length === 0) return;
  const payload: StoredShape = { conversationId: id, locale, savedAt: now };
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
