/**
 * tests/unit/amap-category-map.test.ts —— 高德类目 → 口岸通三级类目映射
 *
 * 只验证「事实归类」规则本身：输入仅 typecode/type/name，不涉及任何抓取内容。
 */
import { describe, expect, it } from 'vitest';
import { legacyCategoryFor, mapAmapCategory } from '../../scripts/lib/amap-category-map.mts';

describe('mapAmapCategory', () => {
  it('餐饮按关键词细分到三级', () => {
    expect(mapAmapCategory({ typecode: '050100', type: '餐饮服务;火锅店', name: '川味火锅' })).toBe('food.hotpot');
    expect(mapAmapCategory({ typecode: '050100', type: '餐饮服务', name: '兰州牛肉拉面' })).toBe('food.noodles');
    expect(mapAmapCategory({ typecode: '050100', type: '餐饮服务', name: '新疆抓饭王' })).toBe('food.xinjiang.polo');
    expect(mapAmapCategory({ typecode: '050100', type: '餐饮服务', name: '伊犁拌面馆' })).toBe('food.xinjiang.lagman');
    expect(mapAmapCategory({ typecode: '050100', type: '餐饮服务', name: '街角咖啡' })).toBe('food.cafe');
  });

  it('餐饮无关键词时落到中餐兜底', () => {
    expect(mapAmapCategory({ typecode: '050200', type: '餐饮服务;中餐厅', name: '金桥饭店' })).toBe('food.restaurant');
  });

  it('住宿按业态细分', () => {
    expect(mapAmapCategory({ typecode: '100100', type: '住宿服务;宾馆酒店', name: '边城宾馆' })).toBe('lodging.guesthouse');
    expect(mapAmapCategory({ typecode: '100100', type: '住宿服务;宾馆酒店', name: '霍尔果斯国际酒店' })).toBe('lodging.hotel');
    expect(mapAmapCategory({ typecode: '100000', type: '住宿服务', name: '丝路青年旅舍' })).toBe('lodging.hostel');
  });

  it('休闲娱乐细分', () => {
    expect(mapAmapCategory({ typecode: '080100', type: '体育休闲服务;洗浴按摩', name: '天山足疗' })).toBe('leisure.massage');
    expect(mapAmapCategory({ typecode: '080100', type: '体育休闲服务', name: '国门景区' })).toBe('leisure.attraction');
    expect(mapAmapCategory({ typecode: '080100', type: '体育休闲服务', name: '某休闲会所' })).toBe('leisure.general');
    expect(mapAmapCategory({ typecode: '080100', type: '体育休闲服务', name: '龙门野生垂钓园' })).toBe('leisure.outdoor.fishing');
    expect(mapAmapCategory({ typecode: '080100', type: '体育休闲服务', name: '城市露营地' })).toBe('leisure.outdoor.camping');
  });

  it('购物与生活服务细分', () => {
    expect(mapAmapCategory({ typecode: '060400', type: '购物服务;超市', name: '口岸综合超市' })).toBe('retail.supermarket');
    expect(mapAmapCategory({ typecode: '060000', type: '购物服务', name: '中哈边民互市市场' })).toBe('retail.market');
    expect(mapAmapCategory({ typecode: '070000', type: '生活服务', name: '口岸货币兑换点' })).toBe('services.exchange');
    expect(mapAmapCategory({ typecode: '070000', type: '生活服务', name: '某某服务部' })).toBe('services.general');
  });

  it('交通设施细分', () => {
    expect(mapAmapCategory({ typecode: '150900', type: '交通设施服务;停车场', name: '合作中心停车场' })).toBe('transport.parking');
    expect(mapAmapCategory({ typecode: '150000', type: '交通设施服务', name: '霍尔果斯客运站' })).toBe('transport.station');
    expect(mapAmapCategory({ typecode: '150000', type: '交通设施服务', name: '某交通点' })).toBe('transport.general');
  });

  it('非目标类目返回 null（不猜）', () => {
    expect(mapAmapCategory({ typecode: '140000', type: '地名地址信息', name: '某某路' })).toBeNull();
    expect(mapAmapCategory({ typecode: '', name: '无类型' })).toBeNull();
  });
});

describe('legacyCategoryFor', () => {
  it('三级类目映射回旧枚举（兼容旧查询）', () => {
    expect(legacyCategoryFor('lodging.hotel')).toBe('hotel');
    expect(legacyCategoryFor('food.hotpot')).toBe('restaurant');
    expect(legacyCategoryFor('retail.market')).toBe('shopping_fulfiller');
    expect(legacyCategoryFor('leisure.massage')).toBe('leisure');
    expect(legacyCategoryFor('services.exchange')).toBe('leisure');
    expect(legacyCategoryFor('transport.parking')).toBe('leisure');
  });
});
