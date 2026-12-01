/**
 * 结构校验：原生小程序清单/页面文件齐备；业务代码不直接触碰全局 my；
 * 三语文案与 i18n 单一事实来源保持一致；支付默认走桩。
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkLocaleParity, localeBundles } from '@ktt/i18n';
import { API_BASE_PATH, MINI_APP_NAME, SUPPORTED_LOCALES, TRADE_PAY_MODE } from '../miniprogram/config';

const ROOT = process.cwd();
const mini = (rel: string) => join(ROOT, 'miniprogram', rel);

const PAGES = [
  'pages/auth/index',
  'pages/orders/index',
  'pages/order-confirm/index',
  'pages/order-detail/index',
  'pages/pay-result/index',
];

describe('小程序结构与契约', () => {
  it('app.json 列出全部页面且每个页面四件套齐备', () => {
    const manifest = JSON.parse(readFileSync(mini('app.json'), 'utf8')) as { pages: string[] };
    expect(manifest.pages).toEqual(PAGES);
    for (const page of PAGES) {
      for (const ext of ['ts', 'axml', 'acss', 'json']) {
        expect(existsSync(mini(page + '.' + ext)), page + '.' + ext).toBe(true);
      }
    }
  });

  it('入口与宿主抽象存在', () => {
    expect(existsSync(mini('app.ts'))).toBe(true);
    expect(existsSync(mini('services/host.ts'))).toBe(true);
    expect(existsSync(mini('services/api.ts'))).toBe(true);
    expect(existsSync(mini('services/payment.ts'))).toBe(true);
  });

  it('除 host.ts 外不直接调用全局 my.*', () => {
    const pattern = /\bmy\.(request|getAuthCode|tradePay|navigateTo|redirectTo|showToast|getStorageSync|setStorageSync|removeStorageSync)\b/;
    // 注释中的说明文字不算直接调用；只检查代码。
    const stripComments = (source: string) =>
      source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const targets = [
      'app.ts',
      'services/api.ts',
      'services/auth.ts',
      'services/orders.ts',
      'services/payment.ts',
      'services/storage.ts',
      'services/index.ts',
      ...PAGES.map((p) => p + '.ts'),
    ];
    for (const rel of targets) {
      expect(pattern.test(stripComments(readFileSync(mini(rel), 'utf8'))), rel).toBe(false);
    }
  });

  it('支付默认桩模式，接口统一 /api/v1', () => {
    expect(MINI_APP_NAME).toBe('kouantong-alipay-mini');
    expect(API_BASE_PATH).toBe('/api/v1');
    expect(TRADE_PAY_MODE).toBe('stub');
    expect(SUPPORTED_LOCALES).toEqual(['zh-CN', 'ru-RU', 'kk-KZ']);
  });

  it('三语文案一致且包含小程序键', () => {
    expect(checkLocaleParity().ok).toBe(true);
    const keys = ['mini.auth.login', 'mini.pay.now', 'mini.pay.stubNotice', 'mini.orders.empty'];
    for (const locale of SUPPORTED_LOCALES) {
      for (const key of keys) {
        expect(localeBundles[locale][key], locale + ':' + key).toBeTruthy();
      }
    }
  });
});
