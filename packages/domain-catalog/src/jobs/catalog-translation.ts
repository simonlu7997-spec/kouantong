/**
 * @ktt/domain-catalog / jobs / catalog-translation —— 批量翻译作业与处理器
 * （ARCH_SPEC Task 13 / §4.3 规则 7：外部调用由 Worker 异步执行）
 */
import type { JobEnqueueInput, JobHandler, JobQueuePort } from '@ktt/jobs';
import type { AppLocale } from '../ports/index.ts';
import type { CatalogTranslationService } from '../application/translation-service.ts';

export const CATALOG_TRANSLATE_JOB_TYPE = 'catalog.translate';

export interface CatalogTranslateJobPayload {
  productIds?: string[];
  locales?: AppLocale[];
  batchSize?: number;
  force?: boolean;
}

/** 入队批量翻译任务；相同 dedupeKey 的活跃任务不重复入队。 */
export async function enqueueCatalogTranslation(
  jobs: JobQueuePort,
  payload: CatalogTranslateJobPayload,
  options: { runAt?: Date; dedupeKey?: string } = {},
): Promise<string> {
  const input: JobEnqueueInput = {
    jobType: CATALOG_TRANSLATE_JOB_TYPE,
    payload,
  };
  if (options.runAt) input.runAt = options.runAt;
  if (options.dedupeKey) input.dedupeKey = options.dedupeKey;
  return jobs.enqueue(input);
}

/** 构造 Worker 处理器：失败时抛错，由 job_queue 的重试语义接管（旧译文保持不变）。 */
export function createCatalogTranslationHandler(
  service: CatalogTranslationService,
): JobHandler {
  return async (payload: unknown): Promise<void> => {
    const data = (payload ?? {}) as CatalogTranslateJobPayload;
    const input: Parameters<CatalogTranslationService['translate']>[0] = {};
    if (data.productIds) input.productIds = data.productIds;
    if (data.locales) input.locales = data.locales;
    if (data.batchSize) input.batchSize = data.batchSize;
    if (data.force) input.force = data.force;
    await service.translate(input);
  };
}
