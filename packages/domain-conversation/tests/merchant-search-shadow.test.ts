/**
 * Phase 4 shadow：新旧路由差异记录（脱敏）。
 *
 * 断言两件事：
 *  1) 差异分类正确（旧链路把什么当店名 → 新链路解析成什么）；
 *  2) 记录里不含原话、商户名、价格、坐标等敏感内容。
 */
import { describe, expect, it } from 'vitest';
import {
  buildMerchantSearchShadowRecord,
  shouldEmitMerchantSearchShadow,
} from '../src/domain/merchant-search-shadow.ts';

const base = {
  conversationId: '11111111-1111-1111-1111-111111111111',
  locale: 'zh-CN' as const,
};

describe('Phase 4 影子差异分类', () => {
  it('「川菜」：旧当店名 → 新判品类', () => {
    const record = buildMerchantSearchShadowRecord({
      ...base,
      intent: 'find_food',
      domain: 'restaurant',
      query: '川菜',
      text: '找川菜',
    });
    expect(record.legacy).toEqual({ treatedAsMerchantName: true, queryLength: 2 });
    expect(record.diffKind).toBe('name_to_category');
    expect(record.semantic.entityTypes).toContain('category');
    expect(record.semantic.categoryCodes.length).toBeGreaterThan(0);
  });

  it('「牛肉面」：旧当店名 → 新判项目', () => {
    const record = buildMerchantSearchShadowRecord({
      ...base,
      intent: 'find_food',
      domain: 'restaurant',
      query: '牛肉面',
      text: '想吃牛肉面',
    });
    expect(record.diffKind).toBe('name_to_offering');
    expect(record.semantic.offeringTermCount).toBe(1);
  });

  it('「八个人要包间」：只有属性条件', () => {
    const record = buildMerchantSearchShadowRecord({
      ...base,
      intent: 'find_food',
      domain: 'restaurant',
      query: '八个人吃饭，要包间',
      text: '八个人吃饭，要包间',
    });
    expect(record.diffKind).toBe('name_to_attribute');
    expect(record.semantic.hardFilterKeys).toContain('partySize');
    expect(record.semantic.hardFilterKeys).toContain('privateRoom');
  });

  it('真实店名：新旧一致，标记 unchanged_name', () => {
    const record = buildMerchantSearchShadowRecord({
      ...base,
      intent: 'find_leisure',
      domain: 'leisure',
      query: '边境足疗',
      text: '找边境足疗',
    });
    expect(record.diffKind).toBe('unchanged_name');
  });

  it('纯浏览（无 query、无实体）标记 new_no_match', () => {
    const record = buildMerchantSearchShadowRecord({
      ...base,
      intent: 'find_hotel',
      domain: 'hotel',
      query: null,
      text: '看看有什么宾馆',
    });
    expect(record.legacy.treatedAsMerchantName).toBe(false);
    expect(record.diffKind).toBe('new_no_match');
  });

  it('同类型多代码（洗澡+按摩）仍归类为品类', () => {
    const record = buildMerchantSearchShadowRecord({
      ...base,
      intent: 'find_leisure',
      domain: 'leisure',
      query: '洗澡还能按摩',
      text: '洗澡还能按摩',
    });
    expect(record.diffKind).toBe('name_to_category');
    expect(record.semantic.categoryCodes.length).toBeGreaterThanOrEqual(2);
  });

  it('跨实体类型（清真 + 川菜）标记 mixed', () => {
    const record = buildMerchantSearchShadowRecord({
      ...base,
      intent: 'find_food',
      domain: 'restaurant',
      query: '清真川菜',
      text: '找清真川菜',
    });
    expect(record.diffKind).toBe('mixed');
    expect(record.semantic.entityTypes).toContain('category');
    expect(record.semantic.entityTypes).toContain('attribute');
  });
});

describe('Phase 4 影子采样时机', () => {
  it('shadow 模式始终采样', () => {
    expect(shouldEmitMerchantSearchShadow('shadow', 0)).toBe(true);
    expect(shouldEmitMerchantSearchShadow('shadow', 1000)).toBe(true);
  });

  it('on 模式但未全量时仍采样 —— 否则自动放量拿不到指标会卡在 0%', () => {
    expect(shouldEmitMerchantSearchShadow('on', 50)).toBe(true);
    expect(shouldEmitMerchantSearchShadow('on', 500)).toBe(true);
  });

  it('on 全量或 off 不采样', () => {
    expect(shouldEmitMerchantSearchShadow('on', 1000)).toBe(false);
    expect(shouldEmitMerchantSearchShadow('off', 0)).toBe(false);
    expect(shouldEmitMerchantSearchShadow('off', 1000)).toBe(false);
  });
});

describe('Phase 4 影子记录脱敏', () => {
  it('记录中不出现原话或商户名', () => {
    const secret = '边境足疗';
    const record = buildMerchantSearchShadowRecord({
      ...base,
      intent: 'find_leisure',
      domain: 'leisure',
      query: secret,
      text: '找' + secret,
    });
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain(secret);
    // 只保留长度与布尔，便于聚合而不泄露内容。
    expect(record.legacy.queryLength).toBe(secret.length);
  });

  it('不包含价格、坐标、联系方式字段', () => {
    const record = buildMerchantSearchShadowRecord({
      ...base,
      intent: 'find_food',
      domain: 'restaurant',
      query: '川菜',
      text: '找川菜',
    });
    const keys = Object.keys(record.semantic) as string[];
    expect(keys).not.toContain('phone');
    expect(keys).not.toContain('address');
    expect(keys).not.toContain('latitude');
    expect(keys).not.toContain('priceFen');
  });
});
