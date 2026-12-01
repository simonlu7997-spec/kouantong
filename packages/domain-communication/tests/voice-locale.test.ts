import { describe, expect, it } from 'vitest';
import { inferLocaleFromText } from '../src/application/realtime-session.ts';

/**
 * 2026-10-12（所有者要求）：语音输出语言必须跟随说话语言。
 * 上游 DashScope 实时 ASR 的 completed 事件不带 language 字段，故按转写文本推断作为兜底。
 */
describe('inferLocaleFromText —— 上游未上报语种时的兜底推断', () => {
  it('中文文本 → zh-CN', () => {
    expect(inferLocaleFromText('我要找口岸附近的宾馆')).toBe('zh-CN');
  });

  it('含哈萨克专有字母的西里尔文本 → kk-KZ', () => {
    expect(inferLocaleFromText('Қайырлы күн, қонақ үй керек')).toBe('kk-KZ');
  });

  it('普通西里尔文本 → ru-RU', () => {
    expect(inferLocaleFromText('Здравствуйте, нужна гостиница')).toBe('ru-RU');
  });

  it('空/空白文本 → null（交回调用方兜底）', () => {
    expect(inferLocaleFromText('')).toBe(null);
    expect(inferLocaleFromText('   ')).toBe(null);
  });
});
