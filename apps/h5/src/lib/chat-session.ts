/**
 * @ktt/h5 / lib / chat-session —— 小二哥会话的跨页面记忆。
 *
 * 问题：ChatPage 在切换 Tab 时被卸载，conversationId 只存在组件 state，
 * 返回后会新建空会话，之前的对话记录就"消失"了。
 *
 * 方案：把当前会话 id 按语言存进 sessionStorage（同标签页有效，关闭即失效），
 * 返回聊天页时先按 id 拉取服务端历史并回放；拉取失败则清掉记忆、回到新会话。
 *
 * 边界：只存会话 id 与语言，不存消息正文，也不含任何 PII。
 */

export const CHAT_SESSION_KEY = 'ktt.chat.session.v1';

export interface StoredChatSession {
  conversationId: string;
  locale: string;
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function loadChatSession(locale: string): StoredChatSession | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(CHAT_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredChatSession>;
    const id = typeof parsed.conversationId === 'string' ? parsed.conversationId.trim() : '';
    if (id.length === 0) return null;
    const storedLocale = typeof parsed.locale === 'string' ? parsed.locale : '';
    return { conversationId: id, locale: storedLocale || locale };
  } catch {
    return null;
  }
}

export function saveChatSession(locale: string, conversationId: string): void {
  const store = storage();
  if (!store) return;
  const id = conversationId.trim();
  if (id.length === 0) return;
  try {
    store.setItem(CHAT_SESSION_KEY, JSON.stringify({ conversationId: id, locale }));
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
