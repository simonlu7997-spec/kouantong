/**
 * @ktt/domain-communication / domain / fallback —— ASR 失败时的文本/快捷短语兜底（§8 / §10.9）。
 *
 * 语音是优先入口但不是唯一入口：ASR 不可用或置信度不足时返回结构化兜底提示，
 * 由 H5/小程序展示转写确认或文本快捷短语；绝不静默提交错误文本。
 */
import type { AppLocale } from '../ports/index.ts';

export interface TextFallback {
  notice: string;
  shortcuts: string[];
}

export const TEXT_FALLBACKS: Record<AppLocale, TextFallback> = {
  'zh-CN': {
    notice: '语音暂时不可用，请改用文字输入或选择下方快捷方式。',
    shortcuts: ['找宾馆', '找餐厅', '代搜商品', '我的订单', '人工客服'],
  },
  'ru-RU': {
    notice: 'Голосовой ввод недоступен, используйте текст или подсказки ниже.',
    shortcuts: ['Найти отель', 'Найти ресторан', 'Поиск товара', 'Мой заказ', 'Оператор'],
  },
  'kk-KZ': {
    notice: 'Дауыспен енгізу қолжетімсіз, мәтінмен жазыңыз немесе төмендегі таңдауды қолданыңыз.',
    shortcuts: ['Қонақүй іздеу', 'Мейрамхана іздеу', 'Тауар іздеу', 'Менің тапсырысым', 'Оператор'],
  },
};

export function textFallbackFor(locale: AppLocale): TextFallback {
  const fallback = TEXT_FALLBACKS[locale] ?? TEXT_FALLBACKS['zh-CN'];
  return { notice: fallback.notice, shortcuts: [...fallback.shortcuts] };
}

/** 转写置信度阈值：低于该值必须展示转写供确认（§8：任务意图识别成功率 <85%）。 */
export const TRANSCRIPT_CONFIRM_THRESHOLD = 0.85;

export function requiresTranscriptConfirmation(confidence: number): boolean {
  return confidence < TRANSCRIPT_CONFIRM_THRESHOLD;
}
