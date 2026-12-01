/**
 * @ktt/api / bootstrap / memory-jobs —— 记忆阶段 3（Memory Gate 3）作业与指标装配（任务 30）。
 *
 * 独立回滚开关 MEMORY_SUMMARY_STAGE3_ENABLED（§6.4）：关闭时**不注册**增量摘要与过期清理 handler
 * （也不入队周期任务），等价阶段 1 行为；表结构保留至下一冻结版本清理。
 * 摘要生成走 @ktt/adapters 的 DeepSeek stub/real 双实现（缺 Key 回退 stub 兜底）。
 */
import type { Env } from '@ktt/config';
import type { Repositories } from '@ktt/db';
import { MemoryMetricsService } from '@ktt/domain-analytics';
import { hasActiveProfileConsent } from '@ktt/domain-identity';
import { createDeepSeekSummaryGenerator } from '@ktt/adapters';
import {
  CONVERSATION_MEMORY_SUMMARY_JOB_TYPE,
  MEMORY_RETENTION_JOB_TYPE,
  MEMORY_SUMMARY_SCAN_JOB_TYPE,
  createConversationMemorySummaryHandler,
  createMemoryRetentionHandler,
  createMemorySummaryScanHandler,
  type JobHandler,
} from '@ktt/jobs';

export interface MemoryJobUseCases {
  /** 阶段 3 开关；false 时 handlers 为空且不调度。 */
  enabled: boolean;
  metrics: MemoryMetricsService;
  /** 生效的摘要生成模式（real 缺 Key 时为 stub）。 */
  summaryMode: 'stub' | 'real';
  handlers: Record<string, JobHandler>;
}

export interface BuildMemoryJobInput {
  env: Env;
  repositories: Repositories;
  metrics?: MemoryMetricsService;
  onSummary?: (message: string, meta: Record<string, unknown>) => void;
  onRetention?: (message: string, meta: Record<string, unknown>) => void;
}

export function buildMemoryJobUseCases(input: BuildMemoryJobInput): MemoryJobUseCases {
  const { env, repositories } = input;
  const metrics = input.metrics ?? new MemoryMetricsService({ metrics: repositories.analyticsDailyMetrics });
  if (!env.MEMORY_SUMMARY_STAGE3_ENABLED) {
    return { enabled: false, metrics, summaryMode: env.DEEPSEEK_SUMMARY_PROVIDER, handlers: {} };
  }

  const bundle = createDeepSeekSummaryGenerator({
    mode: env.DEEPSEEK_SUMMARY_PROVIDER,
    baseUrl: env.DEEPSEEK_BASE_URL,
    apiKey: env.DEEPSEEK_API_KEY ?? null,
    model: env.DEEPSEEK_CHAT_MODEL,
    timeoutMs: env.DEEPSEEK_TIMEOUT_MS,
  });

  const summary = createConversationMemorySummaryHandler({
    store: repositories.conversationMemorySummaries,
    generator: bundle.generator,
    // P2-14：模型调用后、写库前复核同意（撤回竞态）。
    consent: {
      async isActive(visitorId: string): Promise<boolean> {
        const visitor = await repositories.visitors.findById(visitorId);
        return visitor !== null && hasActiveProfileConsent(visitor);
      },
    },
    onResult: (result, at) => {
      if (result.status === 'generated') metrics.recordGeneration(1);
      input.onSummary?.('会话增量摘要完成', { ...result, at: at.toISOString() });
    },
  });

  /**
   * 调度补齐（2026-11-09）：扫描待摘要会话并逐会话入队增量摘要。
   * 此前 `memory.summary.incremental` 没有任何入队方，导致摘要表恒为 0 行。
   */
  const scan = createMemorySummaryScanHandler({
    store: repositories.conversationMemorySummaries,
    queue: repositories.jobs,
    onScan: (result, at) => {
      input.onSummary?.('会话摘要扫描完成', { ...result, at: at.toISOString() });
    },
  });

  const retention = createMemoryRetentionHandler({
    retention: repositories.conversationMemorySummaries,
    onSweep: (result, at) => {
      if (result.expiredSummaries > 0) metrics.recordCleanup(result.expiredSummaries);
      input.onRetention?.('摘要过期清理完成', { ...result, at: at.toISOString() });
    },
  });

  return {
    enabled: true,
    metrics,
    summaryMode: bundle.mode,
    handlers: {
      [CONVERSATION_MEMORY_SUMMARY_JOB_TYPE]: summary as JobHandler,
      [MEMORY_SUMMARY_SCAN_JOB_TYPE]: scan as JobHandler,
      [MEMORY_RETENTION_JOB_TYPE]: retention as JobHandler,
    },
  };
}
