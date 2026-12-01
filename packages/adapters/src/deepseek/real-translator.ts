/**
 * @ktt/adapters / deepseek / real-translator —— DeepSeek 真实协议实现（ARCH_SPEC §7.8）
 *
 * 所有网络调用经可注入的 DeepSeekHttpTransport（默认全局 fetch）；
 * 缺少 DEEPSEEK_API_KEY 时工厂显式报错，绝不伪造「已接通」。
 */
import type { AppLocale, TranslationPort } from '@ktt/domain-catalog';
import { DeepSeekProviderError } from './errors.ts';
import { buildChatRequest, chatCompletionsUrl, parseTranslationResponse } from './protocol.ts';

export interface DeepSeekHttpTransport {
  /** POST application/json，返回响应报文原文。 */
  postJson(url: string, body: unknown, headers: Record<string, string>): Promise<string>;
}

export interface RealDeepSeekTranslatorOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  transport?: DeepSeekHttpTransport;
}

function defaultTransport(): DeepSeekHttpTransport {
  return {
    async postJson(url, body, headers) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      return response.text();
    },
  };
}

export class RealDeepSeekTranslator implements TranslationPort {
  readonly options: RealDeepSeekTranslatorOptions;
  private readonly transport: DeepSeekHttpTransport;

  constructor(options: RealDeepSeekTranslatorOptions) {
    this.options = options;
    this.transport = options.transport ?? defaultTransport();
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
    const results: Array<{
      id: string;
      translations: Partial<Record<AppLocale, string>>;
      descriptions?: Partial<Record<AppLocale, string>>;
    }> = input.items.map((item) => ({
      id: item.id,
      translations: {},
      ...(item.description ? { descriptions: {} } : {}),
    }));
    const indexById = new Map(results.map((entry) => [entry.id, entry]));
    for (const target of input.targets) {
      const body = buildChatRequest({
        model: this.options.model,
        target,
        // description 可为 null：空值不进入 prompt，避免模型返回空描述。
        items: input.items.map((item) => ({
          id: item.id,
          text: item.text,
          ...(item.description ? { description: item.description } : {}),
        })),
      });
      let raw: string;
      try {
        raw = await this.transport.postJson(chatCompletionsUrl(this.options.baseUrl), body, {
          authorization: 'Bearer ' + this.options.apiKey,
          accept: 'application/json',
        });
      } catch (error) {
        throw new DeepSeekProviderError('DEEPSEEK_NETWORK_ERROR', 'DeepSeek 调用失败', {
          target,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      const parsed = parseTranslationResponse(raw, input.items.map((item) => item.id));
      for (const [id, text] of parsed.byId) {
        const entry = indexById.get(id);
        if (entry) entry.translations[target] = text;
      }
      for (const [id, description] of parsed.descriptionById) {
        const entry = indexById.get(id);
        if (entry) {
          entry.descriptions = entry.descriptions ?? {};
          entry.descriptions[target] = description;
        }
      }
    }
    return results;
  }
}
