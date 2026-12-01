/**
 * @ktt/api / services / advice / personalize —— 建议编排：缓存 → 模型（受开关约束）→ 护栏 → 规则降级。
 *
 * 任何失败都不得阻断详情页：降级顺序 缓存命中 → 合法 LLM → 规则模板 → 空建议。
 */
import { buildAdviceCacheKey, hashFactPack, audienceBucket, type AdviceCache } from './cache.ts';
import { validateAdviceOutput } from './guardrails.ts';
import type { AdviceComposerPort } from './composer.ts';
import type { AdviceFactPack, AdvicePersonalizeResult, AdviceReasonCode } from './types.ts';

export type AdviceMode = 'off' | 'shadow' | 'on';

export interface AdvicePersonalizerOptions {
  mode: AdviceMode;
  cache: AdviceCache;
  composer: AdviceComposerPort | null;
  timeoutMs: number;
  promptVersion?: string;
  now?: () => Date;
  /** 开发用：shadow 下把模型原文交给调用方落盘核对（默认不传，不记录）。 */
  captureShadowText?: (pack: AdviceFactPack, text: string) => void;
  onEvent?: (event: {
    outcome: 'llm' | 'rule_fallback';
    reasonCode?: AdviceReasonCode;
    targetType: string;
    latencyMs: number;
    cached: boolean;
    /** shadow：结果只记录不返回。 */
    shadow?: boolean;
    /** 护栏失败时的具体校验码（不含文案内容）。 */
    validationCode?: string;
    /** 护栏失败时的结构化细节（如越界数字值），不含文案正文。 */
    validationDetail?: Record<string, unknown>;
  }) => void;
}

function withTimeout<T>(task: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    task
      .then((value) => resolve(value))
      .catch(() => resolve(null))
      .finally(() => clearTimeout(timer));
  });
}

export function createAdvicePersonalizer(options: AdvicePersonalizerOptions) {
  const now = options.now ?? (() => new Date());
  const promptVersion = options.promptVersion ?? 'advice-v1';

  return async function personalize(pack: AdviceFactPack): Promise<AdvicePersonalizeResult> {
    const startedAt = Date.now();
    const generatedAt = now().toISOString();
    const fallbackText = String(pack.fallbackTemplate.variables.text ?? '').trim();

    const fallback = (reasonCode: AdviceReasonCode | undefined, cached = false): AdvicePersonalizeResult => {
      options.onEvent?.({
        outcome: 'rule_fallback',
        reasonCode,
        targetType: pack.target.type,
        latencyMs: Date.now() - startedAt,
        cached,
      });
      return {
        text: fallbackText,
        claims: [],
        suggestedEntityIds: pack.allowedEntityIds.slice(0, 3),
        mode: 'rule_fallback',
        ...(reasonCode ? { reasonCode } : {}),
        factsVersion: hashFactPack(pack),
        generatedAt,
      };
    };

    if (options.mode === 'off' || options.composer === null) return fallback('disabled');

    const factsHash = hashFactPack(pack);
    const key = buildAdviceCacheKey({
      targetType: pack.target.type,
      targetId: pack.target.id,
      locale: pack.locale,
      factsHash,
      audienceBucket: audienceBucket(pack.audience),
      promptVersion,
      model: options.composer.model,
    });

    const cached = options.cache.get<AdvicePersonalizeResult>(key);
    if (cached) {
      if (options.mode === 'shadow') {
        // 缓存命中也要留痕，否则 shadow 观测量会被 TTL 窗口吞掉。
        options.onEvent?.({
          outcome: cached.mode === 'llm' ? 'llm' : 'rule_fallback',
          ...(cached.reasonCode ? { reasonCode: cached.reasonCode } : {}),
          targetType: pack.target.type,
          latencyMs: Date.now() - startedAt,
          cached: true,
          shadow: true,
        });
        return fallback(cached.reasonCode, true);
      }
      options.onEvent?.({
        outcome: 'llm',
        targetType: pack.target.type,
        latencyMs: Date.now() - startedAt,
        cached: true,
      });
      return { ...cached, generatedAt };
    }

    const producer = async (): Promise<AdvicePersonalizeResult> => {
      const composed = await withTimeout(
        options.composer!.compose({
          locale: pack.locale,
          targetType: pack.target.type,
          targetTitle: pack.target.title,
          facts: pack.facts,
          comparisons: pack.comparisons,
          candidates: pack.allowedEntityIds.slice(0, 8).map((id) => ({ id, title: id })),
        }),
        options.timeoutMs,
      );

      if (!composed) return fallback('timeout');
      options.captureShadowText?.(pack, composed.text);
      const validation = validateAdviceOutput({ text: composed.text, claims: composed.claims, pack });
      if (!validation.ok) {
        options.onEvent?.({
          outcome: 'rule_fallback',
          reasonCode: 'invalid_output',
          targetType: pack.target.type,
          latencyMs: Date.now() - startedAt,
          cached: false,
          validationCode: validation.code,
          validationDetail: 'details' in validation ? validation.details : {},
        });
        return fallback('invalid_output');
      }

      return {
        text: composed.text.trim(),
        claims: composed.claims,
        suggestedEntityIds: pack.allowedEntityIds.slice(0, 3),
        mode: 'llm',
        factsVersion: factsHash,
        generatedAt: now().toISOString(),
      };
    };

    const result = await options.cache.run(key, producer);
    if (options.mode === 'shadow') {
      options.onEvent?.({
        outcome: result.mode === 'llm' ? 'llm' : 'rule_fallback',
        ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
        targetType: pack.target.type,
        latencyMs: Date.now() - startedAt,
        cached: false,
        shadow: true,
      });
      return fallback(result.reasonCode, false);
    }
    options.onEvent?.({
      outcome: result.mode === 'llm' ? 'llm' : 'rule_fallback',
      ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
      targetType: pack.target.type,
      latencyMs: Date.now() - startedAt,
      cached: false,
    });
    return result;
  };
}
