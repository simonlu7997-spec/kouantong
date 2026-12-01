/**
 * 线索 metadata 白名单（P1-3）：任意 JSON 与敏感键一律拒绝。
 */
import { describe, expect, it } from 'vitest';
import { sanitizeLeadMetadata } from '../src/domain/lead.ts';

describe('sanitizeLeadMetadata', () => {
  it('phone 线索允许 phone/deepLink', () => {
    expect(
      sanitizeLeadMetadata({ leadType: 'phone', metadata: { phone: '13800000000' } }),
    ).toEqual({ phone: '13800000000' });
  });

  it('navigation 线索不再接受坐标', () => {
    for (const key of ['latitude', 'longitude', 'lat', 'lng']) {
      expect(() =>
        sanitizeLeadMetadata({ leadType: 'navigation', metadata: { provider: 'amap', [key]: 44.2 } }),
      ).toThrow();
    }
  });

  it('未知键与敏感键被拒绝', () => {
    expect(() => sanitizeLeadMetadata({ leadType: 'phone', metadata: { idCard: '11010119900307123X' } })).toThrow();
    expect(() => sanitizeLeadMetadata({ leadType: 'detail_view', metadata: { rawText: '原始对话' } })).toThrow();
    expect(() => sanitizeLeadMetadata({ leadType: 'promotion_click', metadata: { token: 'abc' } })).toThrow();
    expect(() => sanitizeLeadMetadata({ leadType: 'promotion_click', metadata: { foo: 1 } })).toThrow();
  });

  it('合法导航 metadata 通过且不改变内容', () => {
    expect(
      sanitizeLeadMetadata({ leadType: 'navigation', metadata: { provider: 'amap', destinationName: '口岸宾馆' } }),
    ).toEqual({ provider: 'amap', destinationName: '口岸宾馆' });
  });

  it('超长字符串被拒绝', () => {
    expect(() =>
      sanitizeLeadMetadata({ leadType: 'phone', metadata: { phone: 'x'.repeat(501) } }),
    ).toThrow();
  });
});
