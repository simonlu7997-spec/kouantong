/**
 * @ktt/adapters / deepseek / classifier-factory —— 意图分类 Provider 选择（环境变量 DEEPSEEK_CHAT_PROVIDER）
 *
 *   - 'stub'（默认）：本地确定性实现，无 API Key 也能跑通意图/槽位/降级全链路；
 *   - 'real'：真实 DeepSeek，需 DEEPSEEK_API_KEY，缺失即显式报错（不伪造「已接通」）。
 */
import type { IntentClassifierPort } from '@ktt/domain-conversation';
import { DeepSeekProviderError } from './errors.ts';
import { RealDeepSeekIntentClassifier, type RealDeepSeekIntentClassifierOptions } from './real-classifier.ts';
import { StubDeepSeekIntentClassifier } from './stub-classifier.ts';
import type { DeepSeekHttpTransport } from './real-translator.ts';

export type DeepSeekChatMode = 'stub' | 'real';

export interface DeepSeekClassifierConfigInput {
  mode: DeepSeekChatMode;
  baseUrl: string;
  apiKey?: string | null;
  model: string;
  timeoutMs: number;
}

export interface DeepSeekClassifierBundle {
  mode: DeepSeekChatMode;
  model: string;
  classifier: IntentClassifierPort;
}

export function createDeepSeekClassifier(
  config: DeepSeekClassifierConfigInput,
  deps: { transport?: DeepSeekHttpTransport } = {},
): DeepSeekClassifierBundle {
  if (config.mode === 'real') {
    if (!config.apiKey) {
      throw new DeepSeekProviderError(
        'DEEPSEEK_CONFIG_INVALID',
        'DEEPSEEK_CHAT_PROVIDER=real 但缺少必需配置：DEEPSEEK_API_KEY',
        { missing: ['DEEPSEEK_API_KEY'] },
      );
    }
    const options: RealDeepSeekIntentClassifierOptions = {
      baseUrl: config.baseUrl,
      credential: config.apiKey,
      model: config.model,
      timeoutMs: config.timeoutMs,
      ...(deps.transport ? { transport: deps.transport } : {}),
    };
    return { mode: 'real', model: config.model, classifier: new RealDeepSeekIntentClassifier(options) };
  }
  const classifier = new StubDeepSeekIntentClassifier();
  return { mode: 'stub', model: classifier.model, classifier };
}
