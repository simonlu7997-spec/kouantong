/**
 * @ktt/adapters / deepseek / stub-composer —— 确定性 Composer（无外网）。
 *
 * 仅用于 stub 模式与测试：用第一条事实与第一条比较拼出一句有据陈述。
 */
import type { GroundedComposeInput, GroundedComposerPort, GroundedComposeResult } from '@ktt/domain-conversation';

export class StubGroundedComposer implements GroundedComposerPort {
  readonly model = 'stub-composer';

  async compose(input: GroundedComposeInput): Promise<{ result: GroundedComposeResult | null; meta: { modelName: string; promptVersion: string; latencyMs: number; ok: boolean } }> {
    const started = Date.now();
    const fact = input.facts[0];
    const comparison = input.comparisons[0];
    if (!fact) {
      return { result: null, meta: { modelName: this.model, promptVersion: 'composer-v1', latencyMs: Date.now() - started, ok: false } };
    }
    const sentences = [fact.label + '：' + String(fact.value)];
    const claims = [
      {
        text: sentences[0] as string,
        evidenceFactIds: [fact.factId],
        ...(comparison ? { comparisonIds: [comparison.comparisonId] } : {}),
      },
    ];
    return {
      result: { locale: input.locale, sentences, claims },
      meta: { modelName: this.model, promptVersion: 'composer-v1', latencyMs: Date.now() - started, ok: true },
    };
  }
}
