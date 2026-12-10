import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_SESSION_KEY,
  CHAT_SESSION_TTL_MS,
  clearChatSession,
  loadChatSession,
  saveChatSession,
} from '../src/lib/chat-session.ts';
import type { Choice } from '../src/lib/api.ts';

function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => { map.delete(key); },
    setItem: (key: string, value: string) => { map.set(key, value); },
  } as Storage;
}

const choice = (id: string): Choice => ({
  choiceId: id,
  kind: 'shopping_quote',
  title: '商品 ' + id,
  subtitle: null,
  priceFen: 1000,
  reason: 'normal',
  location: null,
  merchantId: null,
  productId: 'p-' + id,
});

describe('chat-session', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('保存后可读回，且带语言', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveChatSession('ru-RU', 'conv-1', { now: 1000 });
    expect(loadChatSession('ru-RU', 2000)).toEqual({ conversationId: 'conv-1', locale: 'ru-RU' });
  });

  it('推荐候选一并保存并回放（点进详情再返回仍能看到卡片）', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveChatSession('zh-CN', 'conv-1', { choices: [choice('a'), choice('b'), choice('c')], now: 1000 });
    const loaded = loadChatSession('zh-CN', 2000);
    expect(loaded?.choices?.map((item) => item.choiceId)).toEqual(['a', 'b', 'c']);
  });

  it('候选最多保留 3 个，脏数据丢弃', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveChatSession('zh-CN', 'conv-1', {
      choices: [choice('a'), choice('b'), choice('c'), choice('d')],
      now: 1000,
    });
    expect(loadChatSession('zh-CN', 2000)?.choices?.length).toBe(3);
  });

  it('空 id 不写入', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveChatSession('zh-CN', '   ');
    expect(loadChatSession('zh-CN', 2000)).toBeNull();
  });

  it('脏数据返回 null 而不是抛错', () => {
    const store = fakeStorage();
    store.setItem(CHAT_SESSION_KEY, 'not-json');
    vi.stubGlobal('window', { localStorage: store });
    expect(loadChatSession('zh-CN', 2000)).toBeNull();
  });

  it('超过 24 小时视为过期并清除', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveChatSession('zh-CN', 'conv-9', { now: 1000 });
    expect(loadChatSession('zh-CN', 1000 + CHAT_SESSION_TTL_MS + 1)).toBeNull();
  });

  it('旧版本无时间戳的数据不再使用', () => {
    const store = fakeStorage();
    store.setItem(CHAT_SESSION_KEY, JSON.stringify({ conversationId: 'conv-old', locale: 'zh-CN' }));
    vi.stubGlobal('window', { localStorage: store });
    expect(loadChatSession('zh-CN', 2000)).toBeNull();
  });

  it('清除后读不到', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveChatSession('zh-CN', 'conv-2', { now: 1000 });
    clearChatSession();
    expect(loadChatSession('zh-CN', 2000)).toBeNull();
  });

  it('没有 window（SSR/测试环境）时安全降级', () => {
    vi.stubGlobal('window', undefined);
    expect(loadChatSession('zh-CN')).toBeNull();
    expect(() => saveChatSession('zh-CN', 'conv-3')).not.toThrow();
    expect(() => clearChatSession()).not.toThrow();
  });
});
