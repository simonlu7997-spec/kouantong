/**
 * @ktt/domain-promotion / tests —— 三语校验 / allowlist / 时间窗
 */
import { describe, expect, it } from 'vitest';
import { isAllowedTarget, isValidTimeWindow, missingLocales } from '../src/index.ts';

describe('missingLocales', () => {
  it('三语齐全返回空', () => {
    expect(
      missingLocales([
        { locale: 'zh-CN' },
        { locale: 'ru-RU' },
        { locale: 'kk-KZ' },
      ]),
    ).toEqual([]);
  });
  it('缺任一语言即列出', () => {
    expect(missingLocales([{ locale: 'zh-CN' }, { locale: 'kk-KZ' }])).toEqual(['ru-RU']);
  });
});

describe('isAllowedTarget', () => {
  it('external_url 只允许 https', () => {
    expect(isAllowedTarget('external_url', 'https://example.com/x')).toBe(true);
    expect(isAllowedTarget('external_url', 'http://example.com/x')).toBe(false);
    expect(isAllowedTarget('external_url', 'javascript:alert(1)')).toBe(false);
  });
  it('app_target 只允许五屏白名单', () => {
    expect(isAllowedTarget('app_target', '/stay')).toBe(true);
    expect(isAllowedTarget('app_target', '/stay?segment=food')).toBe(true);
    expect(isAllowedTarget('app_target', '/admin')).toBe(false);
    expect(isAllowedTarget('app_target', '/stay?q="x"')).toBe(false);
  });
});

describe('isValidTimeWindow', () => {
  it('ends 必须晚于 starts', () => {
    expect(isValidTimeWindow(new Date('2026-01-01'), new Date('2026-01-02'))).toBe(true);
    expect(isValidTimeWindow(new Date('2026-01-02'), new Date('2026-01-01'))).toBe(false);
  });
});
