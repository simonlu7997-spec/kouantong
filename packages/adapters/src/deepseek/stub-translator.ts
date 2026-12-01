/**
 * @ktt/adapters / deepseek / stub-translator —— 可注入的本地翻译实现（测试/本地开发）
 * 契约与真实实现一致；可用 failNext / blankFor 注入失败或不完整输出，验证「失败保留旧版本」。
 */
import type { AppLocale, TranslationPort } from '@ktt/domain-catalog';
import { DeepSeekProviderError } from './errors.ts';

const PREFIX: Record<AppLocale, string> = {
  'zh-CN': 'ZH',
  'ru-RU': 'RU',
  'kk-KZ': 'KK',
};

export interface StubTranslatorCall {
  sourceLocale: AppLocale;
  targets: AppLocale[];
  itemIds: string[];
}

export class StubDeepSeekTranslator implements TranslationPort {
  readonly model = 'stub-translate';
  readonly calls: StubTranslatorCall[] = [];
  private failTimes = 0;
  private failError: DeepSeekProviderError | null = null;
  private readonly blankIds = new Set<string>();

  /** 注入下一次调用的失败（times 次）。 */
  failNext(error: DeepSeekProviderError, times = 1): void {
    this.failTimes = times;
    this.failError = error;
  }

  /** 让指定 id 返回空白，用于验证「整批不写、保留旧版本」。 */
  blankFor(ids: string[]): void {
    for (const id of ids) this.blankIds.add(id);
  }

  clearBlank(): void {
    this.blankIds.clear();
  }

  async translateBatch(input: {
    sourceLocale: AppLocale;
    targets: AppLocale[];
    items: Array<{ id: string; text: string; description?: string | null }>;
  }): Promise<
    Array<{
      id: string;
      translations: Partial<Record<AppLocale, string>>;
      descriptions?: Partial<Record<AppLocale, string>>;
    }>
  > {
    this.calls.push({
      sourceLocale: input.sourceLocale,
      targets: [...input.targets],
      itemIds: input.items.map((item) => item.id),
    });
    if (this.failTimes > 0 && this.failError) {
      this.failTimes -= 1;
      throw new DeepSeekProviderError(this.failError.code, this.failError.message, this.failError.details);
    }
    return input.items.map((item) => {
      const translations: Partial<Record<AppLocale, string>> = {};
      const descriptions: Partial<Record<AppLocale, string>> = {};
      const hasDescription = typeof item.description === 'string' && item.description.trim() !== '';
      for (const target of input.targets) {
        translations[target] = this.blankIds.has(item.id)
          ? ''
          : '[' + PREFIX[target] + '] ' + item.text.trim();
        if (hasDescription) {
          descriptions[target] = this.blankIds.has(item.id)
            ? ''
            : '[' + PREFIX[target] + '-DESC] ' + String(item.description).trim();
        }
      }
      return { id: item.id, translations, ...(hasDescription ? { descriptions } : {}) };
    });
  }
}
