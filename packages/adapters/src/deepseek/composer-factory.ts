/**
 * @ktt/adapters / deepseek / composer-factory —— 按开关选择 Composer 实现。
 *
 * mode=off → 返回 null（不产生任何调用，现网行为不变）；
 * mode=shadow|on → 按 provider 选 stub/real；real 缺 key 时显式报错，不伪造接通。
 */
import type { GroundedComposerPort } from '@ktt/domain-conversation';
import { DeepSeekProviderError } from './errors.ts';
import { RealGroundedComposer, type RealGroundedComposerOptions } from './real-composer.ts';
import { StubGroundedComposer } from './stub-composer.ts';

export type GroundedComposerMode = 'off' | 'shadow' | 'on';
export type GroundedComposerProvider = 'stub' | 'real';

export interface GroundedComposerFactoryInput {
  mode: GroundedComposerMode;
  provider: GroundedComposerProvider;
  baseUrl: string;
  apiKey?: string | null;
  model: string;
  timeoutMs: number;
}

export function createGroundedComposer(input: GroundedComposerFactoryInput): GroundedComposerPort | null {
  if (input.mode === 'off') return null;
  if (input.provider === 'real') {
    if (!input.apiKey) {
      throw new DeepSeekProviderError('DEEPSEEK_CONFIG_INVALID', 'GROUNDED_COMPOSER 启用 real 但缺少 DEEPSEEK_API_KEY', {
        missing: ['DEEPSEEK_API_KEY'],
      });
    }
    const options: RealGroundedComposerOptions = {
      baseUrl: input.baseUrl,
      credential: input.apiKey,
      model: input.model,
      timeoutMs: input.timeoutMs,
    };
    return new RealGroundedComposer(options);
  }
  return new StubGroundedComposer();
}
