/**
 * @ktt/adapters / deepseek / real-summary-generator —— DeepSeek 真实摘要生成（ARCH_SPEC §7.8）。
 *
 * 所有网络调用经可注入的 DeepSeekHttpTransport（默认全局 fetch）；只输出 JSON 对象，
 * 解析失败抛 DEEPSEEK_INVALID_OUTPUT，由工厂/编排层决定兜底（绝不把非法输出当摘要写入）。
 * 提示词硬性禁止生成价格、库存、订单状态、联系方式等业务事实。
 */
import { DeepSeekProviderError } from './errors.ts';
import type { DeepSeekHttpTransport } from './real-translator.ts';

export interface RealDeepSeekSummaryGeneratorOptions {
  baseUrl: string;
  credential: string;
  model: string;
  timeoutMs: number;
  transport?: DeepSeekHttpTransport;
}

interface SummaryTaskInput {
  conversationId: string;
  locale: string;
  previousText: string | null;
  messages: Array<{ id: string; role: string; text: string }>;
}

interface SummaryDraftOutput {
  text: string;
  structured: Record<string, unknown>;
  intentTags: string[];
  modelName: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
}

export function summaryChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return trimmed.endsWith('/chat/completions') ? trimmed : trimmed + '/chat/completions';
}

export function buildSummaryRequest(model: string, input: SummaryTaskInput): unknown {
  const transcript = input.messages.map((message) => message.role + ': ' + message.text).join('\n');
  return {
    model,
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: [
          '你是跨境口岸服务的会话记忆摘要模块。',
          '只输出一个 JSON 对象，字段固定为：',
          '  summary: 字符串，简洁的中文背景摘要（不要复述敏感信息）；',
          '  intentTags: 字符串数组，取自白名单 [find_hotel, find_food, find_leisure, find_shopping, find_transport]；',
          '禁止输出价格、库存、可订性、订单状态、支付金额、电话/联系方式等业务事实；',
          '禁止输出任何 ID、手机号或证件信息。',
        ].join('\n'),
      },
      { role: 'user', content: '语言: ' + input.locale + '\n会话: \n' + transcript },
    ],
  };
}

export function parseSummaryResponse(raw: string, locale: string): SummaryDraftOutput {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new DeepSeekProviderError('DEEPSEEK_RESPONSE_ERROR', 'DeepSeek 响应不是合法 JSON');
  }
  const body = payload as {
    choices?: Array<{ message?: { content?: unknown } }>;
    usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
  };
  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new DeepSeekProviderError('DEEPSEEK_INVALID_OUTPUT', 'DeepSeek 未返回摘要内容');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new DeepSeekProviderError('DEEPSEEK_INVALID_OUTPUT', '摘要内容不是合法 JSON');
  }
  const record = parsed as { summary?: unknown; intentTags?: unknown };
  const text = typeof record.summary === 'string' ? record.summary.trim() : '';
  if (text.length === 0) {
    throw new DeepSeekProviderError('DEEPSEEK_INVALID_OUTPUT', '摘要文本为空');
  }
  const intentTags = Array.isArray(record.intentTags)
    ? record.intentTags.filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
    : [];
  const promptTokens = typeof body.usage?.prompt_tokens === 'number' ? body.usage.prompt_tokens : null;
  const completionTokens = typeof body.usage?.completion_tokens === 'number' ? body.usage.completion_tokens : null;
  return { text, structured: { locale }, intentTags, modelName: null, promptTokens, completionTokens };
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

export class RealDeepSeekSummaryGenerator {
  readonly options: RealDeepSeekSummaryGeneratorOptions;
  readonly model: string;
  private readonly transport: DeepSeekHttpTransport;

  constructor(options: RealDeepSeekSummaryGeneratorOptions) {
    this.options = options;
    this.model = options.model;
    this.transport = options.transport ?? defaultTransport();
  }

  async summarize(input: SummaryTaskInput): Promise<SummaryDraftOutput> {
    let raw: string;
    try {
      raw = await this.transport.postJson(
        summaryChatCompletionsUrl(this.options.baseUrl),
        buildSummaryRequest(this.options.model, input),
        { authorization: 'Bearer ' + this.options.credential, accept: 'application/json' },
      );
    } catch (error) {
      throw new DeepSeekProviderError('DEEPSEEK_NETWORK_ERROR', 'DeepSeek 摘要调用失败', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    const parsed = parseSummaryResponse(raw, input.locale);
    return { ...parsed, modelName: this.options.model };
  }
}
