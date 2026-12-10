/**
 * @ktt/h5 / lib / stay-session —— 住宿/餐饮页的筛选记忆。
 *
 * 住宿段的筛选条件已经写进 URL（返回时能自动重查），但餐饮/休闲段的搜索词与
 * 开关（营业中/清真/停车）只在组件 state 里，点进商家详情再返回就全丢了。
 *
 * 这里只记餐饮段的筛选条件（不记结果）：返回时按同一条件重新拉取，
 * 既保留用户意图，又不会被 24 小时前的旧价格/旧库存误导。
 */

export const STAY_FOOD_KEY = '***';
export const STAY_FOOD_TTL_MS = 24 * 60 * 60 * 1000;

export interface StayFoodFilters {
  query: string;
  openNow: boolean;
  halal: boolean;
  parking: boolean;
}

interface StoredShape extends StayFoodFilters {
  savedAt: number;
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadStayFoodFilters(now: number = Date.now()): StayFoodFilters | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(STAY_FOOD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredShape>;
    const savedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : 0;
    if (savedAt <= 0 || now - savedAt > STAY_FOOD_TTL_MS) {
      store.removeItem(STAY_FOOD_KEY);
      return null;
    }
    return {
      query: typeof parsed.query === 'string' ? parsed.query : '',
      openNow: parsed.openNow === true,
      halal: parsed.halal === true,
      parking: parsed.parking === true,
    };
  } catch {
    return null;
  }
}

export function saveStayFoodFilters(filters: StayFoodFilters, now: number = Date.now()): void {
  const store = storage();
  if (!store) return;
  const payload: StoredShape = {
    query: filters.query.trim().slice(0, 100),
    openNow: filters.openNow,
    halal: filters.halal,
    parking: filters.parking,
    savedAt: now,
  };
  try {
    store.setItem(STAY_FOOD_KEY, JSON.stringify(payload));
  } catch {
    // 隐私模式/配额满：静默降级。
  }
}

export function clearStayFoodFilters(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(STAY_FOOD_KEY);
  } catch {
    // 同上。
  }
}
