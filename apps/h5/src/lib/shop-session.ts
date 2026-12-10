/**
 * @ktt/h5 / lib / shop-session —— 搜索页（/shop）的结果记忆。
 *
 * 问题：在搜索页搜出 3 个候选，点进商品详情再点返回箭头，ShopPage 重新挂载，
 * quotes 只存在组件 state，结果就"没了"，用户以为搜索白做了。
 *
 * 方案：把「搜索词 + 请求 id + 候选快照」存进 localStorage（24 小时有效期），
 * 返回时原样恢复；过期或会话失效时自然回落到空态。
 *
 * 边界：只存商品标题/价格等展示字段，不含用户身份信息。
 */

export const SHOP_SESSION_KEY = '***';
export const SHOP_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** 与 ShopPage 的 Quote 结构保持一致（仅用于回放展示）。 */
export interface ShopQuoteSnapshot {
  quoteId: string;
  productId?: string | null;
  title: string;
  totalFen: number;
  itemPriceFen: number;
  estimatedShippingFen: number;
  serviceFeeFen: number;
  rank: number;
  sourceLabel?: string;
  deliveryLabel?: string;
  refundLabel?: string;
  imageUrl?: string | null;
}

export interface ShopSession {
  requestId: string | null;
  text: string;
  quotes: ShopQuoteSnapshot[];
}

interface StoredShape extends ShopSession {
  savedAt: number;
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function sanitizeQuotes(raw: unknown): ShopQuoteSnapshot[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is ShopQuoteSnapshot => item !== null && typeof item === 'object').slice(0, 3);
}

export function loadShopSession(now: number = Date.now()): ShopSession | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(SHOP_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredShape>;
    const savedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : 0;
    if (savedAt <= 0 || now - savedAt > SHOP_SESSION_TTL_MS) {
      store.removeItem(SHOP_SESSION_KEY);
      return null;
    }
    const quotes = sanitizeQuotes(parsed.quotes);
    const text = typeof parsed.text === 'string' ? parsed.text : '';
    const requestId = typeof parsed.requestId === 'string' && parsed.requestId.length > 0 ? parsed.requestId : null;
    if (quotes.length === 0 && text.length === 0) return null;
    return { requestId, text, quotes };
  } catch {
    return null;
  }
}

export function saveShopSession(session: ShopSession, now: number = Date.now()): void {
  const store = storage();
  if (!store) return;
  const payload: StoredShape = {
    requestId: session.requestId,
    text: session.text,
    quotes: sanitizeQuotes(session.quotes),
    savedAt: now,
  };
  try {
    store.setItem(SHOP_SESSION_KEY, JSON.stringify(payload));
  } catch {
    // 隐私模式/配额满：静默降级。
  }
}

export function clearShopSession(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(SHOP_SESSION_KEY);
  } catch {
    // 同上。
  }
}
