/**
 * B 项：服务项（Offering）的类别适配与字段映射。
 *
 * 关注三件事，都是纯函数、不依赖组件：
 *   1) 餐饮/休闲看到的是「菜品管理 / 休闲服务管理」，不是笼统的 Offering
 *   2) 默认类型随类别走（餐厅不该默认建成「酒店服务」）
 *   3) 分类/图片先放 attributes：去空白、丢空值、限长，读回时对脏数据返回 null
 */
import { describe, expect, it } from 'vitest';
import {
  defaultOfferingType,
  offeringAttributesFromForm,
  offeringCategoryOf,
  offeringNoun,
  offeringSectionTitle,
} from '../src/lib/offering-form.ts';

describe('服务项类别适配（B 项）', () => {
  it('区块标题按商家类别变化', () => {
    expect(offeringSectionTitle('restaurant')).toBe('菜品管理');
    expect(offeringSectionTitle('leisure')).toBe('休闲服务管理');
    expect(offeringSectionTitle('shopping_fulfiller')).toBe('商品服务管理');
    expect(offeringSectionTitle('hotel')).toBe('Offering（菜单 / 服务项）');
    expect(offeringSectionTitle(null)).toBe('Offering（菜单 / 服务项）');
  });

  it('默认服务项类型与类别匹配（餐厅不再默认酒店服务）', () => {
    expect(defaultOfferingType('restaurant')).toBe('menu_item');
    expect(defaultOfferingType('leisure')).toBe('leisure_service');
    expect(defaultOfferingType('hotel')).toBe('hotel_service');
    expect(defaultOfferingType(undefined)).toBe('menu_item');
  });

  it('表单 → attributes：去空白、丢空值、限长', () => {
    expect(offeringAttributesFromForm({ menuCategory: '  主食  ', imageUrl: '   ' })).toEqual({
      menuCategory: '主食',
    });
    expect(offeringAttributesFromForm({})).toEqual({});
    expect(String(offeringAttributesFromForm({ menuCategory: 'x'.repeat(60) }).menuCategory)).toHaveLength(40);
    expect(String(offeringAttributesFromForm({ imageUrl: 'h'.repeat(600) }).imageUrl)).toHaveLength(500);
  });

  it('读回分类：空白 / 非字符串 / null 一律返回 null（表格显示 —）', () => {
    expect(offeringCategoryOf({ menuCategory: '烤肉' })).toBe('烤肉');
    expect(offeringCategoryOf({ menuCategory: '  ' })).toBeNull();
    expect(offeringCategoryOf({ menuCategory: 42 })).toBeNull();
    expect(offeringCategoryOf(null)).toBeNull();
    expect(offeringCategoryOf(undefined)).toBeNull();
  });

  it('名词随类别变化（按钮与弹窗文案）', () => {
    expect(offeringNoun('restaurant')).toBe('菜品');
    expect(offeringNoun('leisure')).toBe('服务');
    expect(offeringNoun('hotel')).toBe('Offering');
  });
});
