import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCALE, MINI_APP_NAME, SUPPORTED_LOCALES } from '../miniprogram/config';

describe('@ktt/alipay-mini 基础配置', () => {
  it('小程序标识与三语 locale', () => {
    expect(MINI_APP_NAME).toBe('kouantong-alipay-mini');
    expect(SUPPORTED_LOCALES).toEqual(['zh-CN', 'ru-RU', 'kk-KZ']);
    expect(DEFAULT_LOCALE).toBe('zh-CN');
  });
});
