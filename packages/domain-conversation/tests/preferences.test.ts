/**
 * tests / preferences —— v1.0.21 偏好形容词抽取与槽位剥离。
 *
 * 回归的缺陷：LLM 把「性价比高」当商户名塞进 query，仓储按 display_name ILIKE 硬过滤 → 0 候选。
 * 本文件锁定三件事：
 *  1. 偏好词能从文本里被识别并剥离；
 *  2. 剥离后 query 只剩可能的店名（或为空）；
 *  3. 价格带偏好只做稳定排序，不减少候选。
 */
import { describe, expect, it } from 'vitest';
import { extractPreferences } from '../src/domain/preferences.ts';
import { normalizeSlots } from '../src/domain/slots.ts';
import { applyPricePreference } from '../src/domain/present.ts';
import type { ChoiceCandidate } from '../src/ports/index.ts';

function candidate(id: string, priceBand: string | null): ChoiceCandidate {
  return {
    id,
    kind: 'hotel',
    title: id,
    subtitle: '',
    score: 10,
    payload: priceBand === null ? {} : { priceBand },
  };
}

describe('extractPreferences', () => {
  it('识别「性价比高」为预算偏好并清空 remainder', () => {
    const result = extractPreferences('性价比高');
    expect(result.priceBand).toBe('budget');
    expect(result.matched.length).toBeGreaterThan(0);
    expect(result.remainder).toBe('');
  });

  it('把店名与偏好词分开：「无相居性价比高」→ 店名「无相居」', () => {
    const result = extractPreferences('无相居性价比高');
    expect(result.priceBand).toBe('budget');
    expect(result.remainder).toBe('无相居');
  });

  it('「高档」判为 premium', () => {
    expect(extractPreferences('高档酒店').priceBand).toBe('premium');
  });

  it('无事实字段的偏好（干净/安静）只剥离、不给价格带', () => {
    const result = extractPreferences('干净的宾馆');
    expect(result.priceBand).toBeNull();
    expect(result.remainder).toBe('');
  });

  it('空输入安全', () => {
    expect(extractPreferences('')).toEqual({ priceBand: null, matched: [], remainder: '' });
    expect(extractPreferences(undefined as unknown).priceBand).toBeNull();
  });
});

describe('normalizeSlots 剥离偏好词', () => {
  it('「性价比高的宾馆」不再进入 query 槽位', () => {
    const slots = normalizeSlots('find_hotel', { query: '性价比高的宾馆' });
    expect(slots.query).toBeUndefined();
    expect(slots.pricePreference).toBe('budget');
  });

  it('「无相居性价比高」保留店名并记录偏好', () => {
    const slots = normalizeSlots('find_hotel', { query: '无相居性价比高' });
    expect(slots.query).toBe('无相居');
    expect(slots.pricePreference).toBe('budget');
  });

  it('普通店名不受影响', () => {
    const slots = normalizeSlots('find_hotel', { query: '无相居' });
    expect(slots.query).toBe('无相居');
    expect(slots.pricePreference).toBeUndefined();
  });
});

describe('applyPricePreference', () => {
  it('预算偏好把 budget 前置，其余保持原顺序（稳定分区）', () => {
    const list = [candidate('a', 'premium'), candidate('b', 'budget'), candidate('c', 'mid')];
    expect(applyPricePreference(list, 'budget').map((item) => item.id)).toEqual(['b', 'a', 'c']);
  });

  it('不过滤候选：数量不变', () => {
    const list = [candidate('a', null), candidate('b', 'mid')];
    expect(applyPricePreference(list, 'premium')).toHaveLength(2);
  });
});
