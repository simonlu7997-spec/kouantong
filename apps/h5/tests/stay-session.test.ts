import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  STAY_FOOD_KEY,
  STAY_FOOD_TTL_MS,
  clearStayFoodFilters,
  loadStayFoodFilters,
  saveStayFoodFilters,
} from '../src/lib/stay-session.ts';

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

describe('stay-session', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('保存后可读回搜索词与开关', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveStayFoodFilters({ query: '餐厅', openNow: true, halal: true, parking: false }, 1000);
    expect(loadStayFoodFilters(2000)).toEqual({ query: '餐厅', openNow: true, halal: true, parking: false });
  });

  it('超过 24 小时视为过期并清除', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveStayFoodFilters({ query: 'x', openNow: false, halal: false, parking: false }, 1000);
    expect(loadStayFoodFilters(1000 + STAY_FOOD_TTL_MS + 1)).toBeNull();
  });

  it('脏数据返回 null 而不是抛错', () => {
    const store = fakeStorage();
    store.setItem(STAY_FOOD_KEY, 'not-json');
    vi.stubGlobal('window', { localStorage: store });
    expect(loadStayFoodFilters(2000)).toBeNull();
  });

  it('搜索词超长会截断', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveStayFoodFilters({ query: 'x'.repeat(300), openNow: false, halal: false, parking: false }, 1000);
    expect(loadStayFoodFilters(2000)?.query.length).toBe(100);
  });

  it('清除后读不到', () => {
    vi.stubGlobal('window', { localStorage: fakeStorage() });
    saveStayFoodFilters({ query: 'x', openNow: false, halal: false, parking: false }, 1000);
    clearStayFoodFilters();
    expect(loadStayFoodFilters(2000)).toBeNull();
  });

  it('没有 window 时安全降级', () => {
    vi.stubGlobal('window', undefined);
    expect(loadStayFoodFilters()).toBeNull();
    expect(() => saveStayFoodFilters({ query: 'x', openNow: false, halal: false, parking: false })).not.toThrow();
    expect(() => clearStayFoodFilters()).not.toThrow();
  });
});
