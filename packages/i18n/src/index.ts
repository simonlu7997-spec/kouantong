/**
 * @ktt/i18n —— i18next + ICU，三 locale：zh-CN / ru-RU / kk-KZ（ARCH_SPEC §3 / §4.1 #17 / §10.4）
 *
 * 本包是**三语文案的唯一事实来源**（H5 / 小程序 / 后台共享）：
 *  - `resources`：i18next 兼容的资源包（defaultNS = translation）；
 *  - `translate(locale, key, values)`：ICU MessageFormat 渲染（复数/变量），回退 zh-CN；
 *  - `checkLocaleParity()`：三语键集合一致性检查（§10.4：pnpm i18n:check 退出码 0）。
 */
// 具名导入：raw Node (ESM) 下 default 是 CJS interop 对象（非构造函数），会导致 ICU 渲染静默回退为原模板；
// 具名导出在 Node 与打包器下都解析为构造函数。
import { IntlMessageFormat } from 'intl-messageformat';
import zhCN from './locales/zh-CN/index.ts';
import ruRU from './locales/ru-RU/index.ts';
import kkKZ from './locales/kk-KZ/index.ts';

export const moduleName = '@ktt/i18n' as const;
export const moduleDescription = 'i18next + ICU，三 locale：zh-CN / ru-RU / kk-KZ' as const;
export type ModuleName = typeof moduleName;

export const SUPPORTED_LOCALES = ['zh-CN', 'ru-RU', 'kk-KZ'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'zh-CN';
export const I18N_NAMESPACE = 'translation' as const;

export type MessageKey = keyof typeof zhCN;

export const localeBundles: Record<Locale, Record<string, string>> = {
  'zh-CN': zhCN,
  'ru-RU': ruRU,
  'kk-KZ': kkKZ,
};

/** i18next 兼容资源：{ 'zh-CN': { translation: {...} }, ... } */
export const resources: Record<Locale, { translation: Record<string, string> }> = {
  'zh-CN': { translation: zhCN },
  'ru-RU': { translation: ruRU },
  'kk-KZ': { translation: kkKZ },
};

export function isSupportedLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function normalizeLocale(value: unknown): Locale {
  if (isSupportedLocale(value)) return value;
  if (typeof value === 'string') {
    const lower = value.toLowerCase();
    if (lower.startsWith('zh')) return 'zh-CN';
    if (lower.startsWith('ru')) return 'ru-RU';
    if (lower.startsWith('kk')) return 'kk-KZ';
  }
  return DEFAULT_LOCALE;
}

export function keysOf(locale: Locale): string[] {
  return Object.keys(localeBundles[locale]).sort();
}

/** 三语键集合一致性检查（§10.4）。 */
export function checkLocaleParity(): { ok: boolean; missing: Record<Locale, string[]>; extra: Record<Locale, string[]> } {
  const reference = keysOf(DEFAULT_LOCALE);
  const referenceSet = new Set(reference);
  const missing = { 'zh-CN': [], 'ru-RU': [], 'kk-KZ': [] } as Record<Locale, string[]>;
  const extra = { 'zh-CN': [], 'ru-RU': [], 'kk-KZ': [] } as Record<Locale, string[]>;
  for (const locale of SUPPORTED_LOCALES) {
    const keys = keysOf(locale);
    const set = new Set(keys);
    missing[locale] = reference.filter((key) => !set.has(key));
    extra[locale] = keys.filter((key) => !referenceSet.has(key));
  }
  const ok = SUPPORTED_LOCALES.every((locale) => missing[locale].length === 0 && extra[locale].length === 0);
  return { ok, missing, extra };
}

const formatterCache = new Map<string, IntlMessageFormat>();

function formatterFor(locale: Locale, message: string): IntlMessageFormat {
  const cacheKey = locale + '\u0000' + message;
  const cached = formatterCache.get(cacheKey);
  if (cached) return cached;
  const formatter = new IntlMessageFormat(message, locale);
  formatterCache.set(cacheKey, formatter);
  return formatter;
}

export type MessageValues = Record<string, string | number | boolean | Date | null | undefined>;

/**
 * ICU 渲染：先查 locale，缺失回退 zh-CN，再缺失则原样返回 key（便于发现漏配）。
 * 渲染异常（非法 ICU）时回退为原始文案，绝不抛错打断 UI。
 */
export function translate(locale: Locale, key: string, values: MessageValues = {}): string {
  const bundle = localeBundles[locale] ?? localeBundles[DEFAULT_LOCALE];
  const message = bundle[key] ?? localeBundles[DEFAULT_LOCALE][key];
  if (message === undefined) return key;
  try {
    return String(formatterFor(locale, message).format(values));
  } catch {
    return message;
  }
}

export function createTranslator(locale: Locale): (key: string, values?: MessageValues) => string {
  return (key, values) => translate(locale, key, values);
}

export { zhCN, ruRU, kkKZ };
