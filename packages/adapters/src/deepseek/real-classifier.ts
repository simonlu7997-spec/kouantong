/**
 * @ktt/adapters / deepseek / real-classifier —— DeepSeek 真实意图分类（ARCH_SPEC §7.8 LLMPort）。
 * 所有网络调用经可注入 DeepSeekHttpTransport（默认全局 fetch）。
 */
import type {
  ClassifierInput,
  Intent,
  IntentClassifierPort,
  LLMPort,
  IntentResult,
} from '@ktt/domain-conversation';
import { parseIntentResult } from '@ktt/domain-conversation';
import { DeepSeekProviderError } from './errors.ts';
import {
  buildIntentChatRequest,
  intentChatCompletionsUrl,
  parseIntentEnvelope,
} from './intent-protocol.ts';
import type { DeepSeekHttpTransport } from './real-translator.ts';

export interface RealDeepSeekIntentClassifierOptions {
  baseUrl: string;
  /** DeepSeek 密钥（环境变量注入）。 */
  credential: string;
  model: string;
  timeoutMs: number;
  transport?: DeepSeekHttpTransport;
}

/**
 * 默认 Transport：带 timeoutMs 超时（AbortSignal.timeout）。
 * 超时/网络异常统一抛 DEEPSEEK_NETWORK_ERROR，由编排层降级到关键词规则并回退 i18n 话术模板
 * （§3.2 模板兜底：LLM 不可用/超时不得阻断核心旅程）。
 */
function defaultTransport(timeoutMs: number): DeepSeekHttpTransport {
  return {
    async postJson(url, body, headers) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        ...(timeoutMs > 0 ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      });
      return response.text();
    },
  };
}

export class RealDeepSeekIntentClassifier implements IntentClassifierPort {
  readonly options: RealDeepSeekIntentClassifierOptions;
  private readonly transport: DeepSeekHttpTransport;

  constructor(options: RealDeepSeekIntentClassifierOptions) {
    this.options = options;
    this.transport = options.transport ?? defaultTransport(options.timeoutMs);
  }

  async classify(input: ClassifierInput): Promise<unknown> {
    const body = buildIntentChatRequest({
      model: this.options.model,
      locale: input.locale,
      text: input.text,
      allowedIntents: input.allowedIntents,
      context: {
        recentTurns: input.context.recentTurns,
        slotValues: input.context.slotValues,
        ...(input.context.choiceSnapshot ? { choiceSnapshot: input.context.choiceSnapshot } : {}),
      },
    });
    let raw: string;
    try {
      raw = await this.transport.postJson(intentChatCompletionsUrl(this.options.baseUrl), body, {
        authorization: 'Bearer ' + this.options.credential,
        accept: 'application/json',
      });
    } catch (error) {
      throw new DeepSeekProviderError('DEEPSEEK_NETWORK_ERROR', 'DeepSeek 意图分类调用失败', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    return parseIntentEnvelope(raw);
  }
}

/** §7.8 LLMPort 包装：把严格校验后的意图结果返回给调用方。 */
export class DeepSeekLLMPort implements LLMPort {
  readonly classifier: IntentClassifierPort;

  constructor(classifier: IntentClassifierPort) {
    this.classifier = classifier;
  }

  async classifyIntent(input: {
    locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
    text: string;
    allowedIntents: Intent[];
  }): Promise<IntentResult> {
    const raw = await this.classifier.classify({
      locale: input.locale,
      text: input.text,
      allowedIntents: input.allowedIntents,
      context: { recentTurns: [], slotValues: {} },
    });
    const parsed = parseIntentResult(raw);
    if (!parsed.ok) {
      throw new DeepSeekProviderError(
        'DEEPSEEK_INVALID_OUTPUT',
        '模型输出未通过严格校验：' + parsed.reason,
        {
          issues: parsed.issues,
        },
      );
    }
    return parsed.value;
  }
}
