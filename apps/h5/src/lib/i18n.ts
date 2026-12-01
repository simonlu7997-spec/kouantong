/**
 * @ktt/h5 / lib / i18n —— i18next 负责语言状态/资源，@ktt/i18n 负责 ICU 渲染（三语）。
 */
import { useCallback, useEffect, useState } from 'react';
import i18n from 'i18next';
import {
  resources,
  normalizeLocale,
  translate,
  SUPPORTED_LOCALES,
  type Locale,
  type MessageValues,
} from '@ktt/i18n';

export const LOCALE_STORAGE_KEY = 'ktt.locale';

function detectInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved) return normalizeLocale(saved);
  } catch {
    /* ignore */
  }
  return normalizeLocale(typeof navigator === 'undefined' ? 'zh-CN' : navigator.language);
}

void i18n.init({
  resources,
  lng: detectInitialLocale(),
  fallbackLng: 'zh-CN',
  supportedLngs: [...SUPPORTED_LOCALES],
  defaultNS: 'translation',
  interpolation: { escapeValue: false },
});

export function currentLocale(): Locale {
  return normalizeLocale(i18n.language);
}

export async function setLocale(locale: Locale): Promise<void> {
  await i18n.changeLanguage(locale);
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    /* ignore */
  }
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
}

document.documentElement.lang = currentLocale();

export interface LocaleTools {
  locale: Locale;
  t: (key: string, values?: MessageValues) => string;
  change: (locale: Locale) => void;
}

export function useLocale(): LocaleTools {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const handler = () => setTick((value) => value + 1);
    i18n.on('languageChanged', handler);
    return () => {
      i18n.off('languageChanged', handler);
    };
  }, []);
  void tick;
  const locale = currentLocale();
  // t 必须保持引用稳定：调用方常把它放进 useCallback / useEffect 的依赖里，
  // 若每次渲染都新建函数，会让依赖永远变化 → effect 反复执行 → 无限请求。
  // （订单页实测踩到：同一订单被反复拉取，后一次失败把已渲染的页面上又盖了一句报错。）
  const t = useCallback((key: string, values?: MessageValues) => translate(locale, key, values), [locale]);
  const change = useCallback((next: Locale) => {
    void setLocale(next);
  }, []);
  return { locale, t, change };
}
