/**
 * @ktt/adapters / deepseek / real-composer —— 真实 DeepSeek Composer（temperature 0.3）。
 * 超时/非法 JSON/网络异常一律返回 null，由编排层回退模板，不阻断候选展示。
 */
import type { GroundedComposeInput, GroundedComposerPort, GroundedComposeResult } from '@ktt/domain-conversation';
import { buildComposerChatRequest, parseComposerEnvelope, COMPOSER_PROMPT_VERSION } from './composer-protocol.ts';

export interface RealGroundedComposerOptions {
  baseUrl: string;
  credential: string;
  model: string;
  timeoutMs: number;
}

export class RealGroundedComposer implements GroundedComposerPort {
  readonly model: string;
  private readonly options: RealGroundedComposerOptions;

  constructor(options: RealGroundedComposerOptions) {
    this.options = options;
    this.model = options.model;
  }

  async compose(input: GroundedComposeInput): Promise<{
    result: GroundedComposeResult | null;
    meta: { modelName: string; promptVersion: string; latencyMs: number; ok: boolean; failureClass?: string };
  }> {
    const started = Date.now();
    const url = this.options.baseUrl.replace(/\/$/, '') + '/chat/completions';
    const body = buildComposerChatRequest({
      model: this.options.model,
      locale: input.locale,
      ...(input.userRequest ? { userRequest: input.userRequest } : {}),
      facts: input.facts,
      comparisons: input.comparisons,
      candidateTitles: input.candidates.map((candidate) => candidate.title),
    });
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + this.options.credential },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
      if (!response.ok) {
        return { result: null, meta: { modelName: this.model, promptVersion: COMPOSER_PROMPT_VERSION, latencyMs: Date.now() - started, ok: false, failureClass: 'http_' + response.status } };
      }
      const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const content = data.choices?.[0]?.message?.content ?? '';
      const result = parseComposerEnvelope(content);
      return {
        result,
        meta: {
          modelName: this.model,
          promptVersion: COMPOSER_PROMPT_VERSION,
          latencyMs: Date.now() - started,
          ok: result !== null,
          ...(result === null ? { failureClass: 'invalid_json' } : {}),
        },
      };
    } catch (error) {
      const failureClass = error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network';
      return { result: null, meta: { modelName: this.model, promptVersion: COMPOSER_PROMPT_VERSION, latencyMs: Date.now() - started, ok: false, failureClass } };
    }
  }
}
