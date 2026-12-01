import { describe, expect, it } from 'vitest';
import {
  applyProfileTtl,
  MEMORY_FACT_TTL_DAYS,
  filterUnexpiredFacts,
  isFactExpired,
  ttlMsForFact,
} from '../src/domain/memory-ttl.ts';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-11-09T00:00:00Z');

describe('短 TTL 情境记忆', () => {
  it('情境型偏好 30 天过期，稳定偏好久一些', () => {
    expect(MEMORY_FACT_TTL_DAYS.hotel_preference).toBe(30);
    expect(MEMORY_FACT_TTL_DAYS.shopping_preference).toBe(30);
    expect(MEMORY_FACT_TTL_DAYS.dining_preference).toBe(30);
    expect(MEMORY_FACT_TTL_DAYS.price_band).toBeGreaterThan(30);
    expect(MEMORY_FACT_TTL_DAYS.communication_preference).toBeGreaterThan(30);
  });

  it('恰好等于 TTL 不过期，超过一天才过期', () => {
    const at = new Date(now.getTime() - 30 * DAY);
    expect(isFactExpired({ factKey: 'hotel_preference', observedAt: at }, now)).toBe(false);
    expect(
      isFactExpired({ factKey: 'hotel_preference', observedAt: new Date(at.getTime() - DAY) }, now),
    ).toBe(true);
  });

  it('不同键使用各自 TTL', () => {
    const old = new Date(now.getTime() - 100 * DAY);
    expect(isFactExpired({ factKey: 'hotel_preference', observedAt: old }, now)).toBe(true);
    expect(isFactExpired({ factKey: 'price_band', observedAt: old }, now)).toBe(false);
    expect(ttlMsForFact('price_band')).toBe(365 * DAY);
  });

  it('过滤保持原顺序并剔除过期项', () => {
    const facts = [
      { id: 'a', factKey: 'dining_preference' as const, observedAt: new Date(now.getTime() - 40 * DAY) },
      { id: 'b', factKey: 'price_band' as const, observedAt: new Date(now.getTime() - 40 * DAY) },
      { id: 'c', factKey: 'shopping_preference' as const, observedAt: new Date(now.getTime() - 1 * DAY) },
    ];
    expect(filterUnexpiredFacts(facts, now).map((f) => f.id)).toEqual(['b', 'c']);
  });

  it('非法时间视为过期（不把脏数据当有效记忆）', () => {
    expect(isFactExpired({ factKey: 'price_band', observedAt: new Date('invalid') }, now)).toBe(true);
  });
});

describe('L1 注入侧 TTL（user_profiles）', () => {
  const profile = {
    routeText: '霍尔果斯 -> 阿拉木图',
    vehicleType: 'sedan',
    priceBand: 'mid' as const,
    visitFrequency: 'weekly',
    preferences: { language: 'ru' },
  };

  it('新鲜画像全部保留', () => {
    const fresh = applyProfileTtl({ ...profile, updatedAt: new Date(now.getTime() - 10 * DAY) }, now);
    expect(fresh.routeText).toBe(profile.routeText);
    expect(fresh.priceBand).toBe(profile.priceBand);
    expect(fresh.preferences).toEqual(profile.preferences);
  });

  it('超过各自 TTL 的字段被丢弃，其余保留', () => {
    const result = applyProfileTtl({ ...profile, updatedAt: new Date(now.getTime() - 100 * DAY) }, now);
    expect(result.routeText).toBeUndefined();
    expect(result.vehicleType).toBe('sedan');
    expect(result.priceBand).toBe('mid');
  });

  it('缺 updatedAt 视为不可验证 → 丢弃字段（隐私优先）', () => {
    const result = applyProfileTtl(profile, now);
    expect(result.routeText).toBeUndefined();
    expect(result.priceBand).toBeUndefined();
    expect(result.preferences).toBeUndefined();
  });
});
