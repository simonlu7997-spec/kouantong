import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SHOP_SESSION_KEY,
  SHOP_SESSION_TTL_MS,
  clearShopSession,
  loadShopSession,
  saveShopSession,
} from '../src/lib/shop-session.ts';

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

const quote = (id: string) => ({
  quoteId: id,
  productId: 'p-' + id,
  title: '商品 ' + id,
  totalFen: 1000,
  itemPriceFen: 900,
  estimatedShippingFen: 50,
  serviceFeeFen: 50,
  rank: 1,
});

describe('shop-session', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('保存后可读回搜索词、请求 id 与候选', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveShopSession({ requestId: 'req-1', text: '移动电源', quotes: [quote('a'), quote('b'), quote('c')] }, 1000);
    const loaded = loadShopSession(2000);
    expect(loaded?.requestId).toBe('req-1');
    expect(loaded?.text).toBe('移动电源');
    expect(loaded?.quotes.map((item) => item.quoteId)).toEqual(['a', 'b', 'c']);
  });

  it('候选最多保留 3 个', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveShopSession({ requestId: null, text: 'x', quotes: [quote('a'), quote('b'), quote('c'), quote('d')] }, 1000);
    expect(loadShopSession(2000)?.quotes.length).toBe(3);
  });

  it('超过 24 小时视为过期并清除', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveShopSession({ requestId: null, text: 'x', quotes: [quote('a')] }, 1000);
    expect(loadShopSession(1000 + SHOP_SESSION_TTL_MS + 1)).toBeNull();
  });

  it('脏数据返回 null 而不是抛错', () => {
    const store = fakeStorage();
    store.setItem(SHOP_SESSION_KEY, 'not-json');
    vi.stubGlobal('window', { localStorage: store });
    expect(loadShopSession(2000)).toBeNull();
  });

  it('空内容不写入有意义数据', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveShopSession({ requestId: null, text: '', quotes: [] }, 1000);
    expect(loadShopSession(2000)).toBeNull();
  });

  it('清除后读不到', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveShopSession({ requestId: 'r', text: 'x', quotes: [quote('a')] }, 1000);
    clearShopSession();
    expect(loadShopSession(2000)).toBeNull();
  });

  it('没有 window 时安全降级', () => {
    vi.stubGlobal('window', undefined);
    expect(loadShopSession()).toBeNull();
    expect(() => saveShopSession({ requestId: null, text: 'x', quotes: [] })).not.toThrow();
    expect(() => clearShopSession()).not.toThrow();
  });
});
