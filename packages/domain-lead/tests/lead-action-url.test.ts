/**
 * 客户端 deepLink 白名单（P2-16）。
 */
import { describe, expect, it } from 'vitest';
import { buildActionUrl, sanitizeClientDeepLink } from '../src/domain/lead.ts';

const merchant = { latitude: 44.2, longitude: 80.4 };

describe('sanitizeClientDeepLink', () => {
  it('白名单域名 https 通过', () => {
    expect(sanitizeClientDeepLink('https://kouantong.pect-dapp.io/merchant/1')).toBe(
      'https://kouantong.pect-dapp.io/merchant/1',
    );
  });

  it('非 https / 自定义 scheme / 任意域名一律拒绝', () => {
    expect(sanitizeClientDeepLink('http://kouantong.pect-dapp.io/x')).toBeNull();
    expect(sanitizeClientDeepLink('file:///etc/passwd')).toBeNull();
    expect(sanitizeClientDeepLink('javascript:alert(1)')).toBeNull();
    expect(sanitizeClientDeepLink('bianxiaoer://map?city=kashgar')).toBeNull();
    expect(sanitizeClientDeepLink('https://evil.example.com/x')).toBeNull();
    expect(sanitizeClientDeepLink('https://user:pass@kouantong.pect-dapp.io/x')).toBeNull();
    expect(sanitizeClientDeepLink(123)).toBeNull();
  });
});

describe('buildActionUrl', () => {
  it('客户端 deepLink 不合法时回落到服务端生成的动作 URL', () => {
    expect(
      buildActionUrl({ leadType: 'phone', merchant, metadata: { deepLink: 'file:///x', phone: '13800000000' } }),
    ).toBe('tel:13800000000');
  });

  it('导航线索使用商家坐标生成 geo:', () => {
    expect(buildActionUrl({ leadType: 'navigation', merchant, metadata: {} })).toBe('geo:44.2,80.4');
  });
});
