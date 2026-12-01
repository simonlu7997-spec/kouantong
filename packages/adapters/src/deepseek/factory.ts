/**
 * @ktt/adapters / deepseek / factory —— DeepSeek Translator 选择与切换
 *
 * 环境变量 DEEPSEEK_TRANSLATE_PROVIDER：
 *   - 'stub'（默认）：本地确定性实现，无 API Key 也能跑通批量/哈希去重/失败保留全链路；
 *   - 'real'：真实 DeepSeek API，需 DEEPSEEK_API_KEY，缺失即显式报错（不伪造「已接通」）。
 */
import type { TranslationPort } from '@ktt/domain-catalog';
import { DeepSeekProviderError } from './errors.ts';
import { RealDeepSeekTranslator, type DeepSeekHttpTransport } from './real-translator.ts';
import { StubDeepSeekTranslator } from './stub-translator.ts';

export type DeepSeekTranslateMode = 'stub' | 'real';

export interface DeepSeekTranslatorConfigInput {
  mode: DeepSeekTranslateMode;
  baseUrl: string;
  apiKey?: string | null;
  model: string;
  timeoutMs: number;
}

export interface DeepSeekTranslatorBundle {
  mode: DeepSeekTranslateMode;
  model: string;
  translator: TranslationPort;
}

export function createDeepSeekTranslator(
  config: DeepSeekTranslatorConfigInput,
  deps: { transport?: DeepSeekHttpTransport } = {},
): DeepSeekTranslatorBundle {
  if (config.mode === 'real') {
    if (!config.apiKey) {
      throw new DeepSeekProviderError(
        'DEEPSEEK_CONFIG_INVALID',
        'DEEPSEEK_TRANSLATE_PROVIDER=real 但缺少必需配置：DEEPSEEK_API_KEY',
        { missing: ['DEEPSEEK_API_KEY'] },
      );
    }
    const translator = new RealDeepSeekTranslator({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: config.model,
      timeoutMs: config.timeoutMs,
      ...(deps.transport ? { transport: deps.transport } : {}),
    });
    return { mode: 'real', model: config.model, translator };
  }
  const translator = new StubDeepSeekTranslator();
  return { mode: 'stub', model: translator.model, translator };
}
