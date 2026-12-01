import { describe, expect, it } from 'vitest';

import {
  checkLocaleParity,
  createTranslator,
  normalizeLocale,
  resources,
  SUPPORTED_LOCALES,
  translate,
} from '../src/index';

describe('@ktt/i18n 三语资源', () => {
  it('覆盖 zh-CN / ru-RU / kk-KZ', () => {
    expect([...SUPPORTED_LOCALES]).toEqual(['zh-CN', 'ru-RU', 'kk-KZ']);
    expect(Object.keys(resources)).toEqual(['zh-CN', 'ru-RU', 'kk-KZ']);
  });

  it('三语键集合完全一致', () => {
    const parity = checkLocaleParity();
    expect(parity.ok).toBe(true);
    expect(parity.missing['ru-RU']).toEqual([]);
    expect(parity.missing['kk-KZ']).toEqual([]);
  });

  it('ICU 复数：中俄哈三种语言', () => {
    expect(translate('zh-CN', 'hotel.nights', { count: 2 })).toContain('2');
    expect(translate('ru-RU', 'hotel.nights', { count: 2 })).toContain('2');
    expect(translate('ru-RU', 'hotel.nights', { count: 5 })).toContain('5');
    expect(translate('kk-KZ', 'hotel.nights', { count: 3 })).toContain('3');
  });

  it('缺失 key 原样返回；未知 locale 回退 zh-CN', () => {
    expect(translate('zh-CN', 'nonexistent.key')).toBe('nonexistent.key');
    expect(normalizeLocale('ru')).toBe('ru-RU');
    expect(createTranslator('kk-KZ')('app.title')).toBe('Коуаньтун');
  });

  it('占位符确实被 ICU 渲染（代搜确认文案）', () => {
    expect(translate('zh-CN', 'confirm.budgetWithin', { amount: '100.00' })).toBe('100.00 元以内');
    expect(translate('zh-CN', 'confirm.contactWithin', { hours: 2 })).toContain('2');
    expect(translate('kk-KZ', 'confirm.contactWithin', { hours: 2 })).toContain('2');
  });

  it('ICU 构造函数经具名导出可用（防 raw Node ESM 下 default interop 静默回退为原模板）', async () => {
    const mod = await import('intl-messageformat');
    expect(typeof mod.IntlMessageFormat).toBe('function');
  });
});
