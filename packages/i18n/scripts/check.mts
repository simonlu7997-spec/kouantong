#!/usr/bin/env node
/**
 * packages/i18n/scripts/check.mts —— 三语键集合一致性检查（ARCH_SPEC §10.4：pnpm i18n:check 退出码 0）
 */
import process from 'node:process';
import { checkLocaleParity, keysOf, DEFAULT_LOCALE, SUPPORTED_LOCALES } from '../src/index.ts';

const parity = checkLocaleParity();
console.log('locale keys:');
for (const locale of SUPPORTED_LOCALES) {
  console.log('  ' + locale + ': ' + String(keysOf(locale).length) + ' keys');
}
if (!parity.ok) {
  console.error('i18n:check FAILED — 三语键集合不一致（基准 ' + DEFAULT_LOCALE + '）');
  for (const locale of SUPPORTED_LOCALES) {
    if (parity.missing[locale].length > 0) {
      console.error('  ' + locale + ' 缺少: ' + parity.missing[locale].join(', '));
    }
    if (parity.extra[locale].length > 0) {
      console.error('  ' + locale + ' 多余: ' + parity.extra[locale].join(', '));
    }
  }
  process.exit(1);
}
console.log('i18n:check OK — 三语键集合完全一致');
