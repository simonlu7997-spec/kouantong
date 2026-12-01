/**
 * @ktt/domain-analytics / application / retention-service —— 埋点明细数据保留（ARCH_SPEC §2.4）。
 *
 * 明细默认 365 天后聚合或删除；本服务在日聚合完成后按需清理过期明细，走 job_queue。
 */
import { ANALYTICS_RETENTION_JOB_TYPE, type AnalyticsJobHandler } from '../domain/job-types.ts';
import { RETENTION_DAYS } from '../domain/event-names.ts';
import type { AnalyticsEventRepositoryPort, ClockPort } from '../ports/index.ts';

export interface RetentionDeps {
  source: AnalyticsEventRepositoryPort;
  clock: ClockPort;
  retentionDays?: number;
}

export class AnalyticsRetentionService {
  readonly deps: RetentionDeps;

  constructor(deps: RetentionDeps) {
    this.deps = deps;
  }

  async purge(): Promise<{ purged: number; cutoff: string }> {
    const days = this.deps.retentionDays ?? RETENTION_DAYS;
    const cutoff = new Date(this.deps.clock.now().getTime() - days * 24 * 60 * 60 * 1000);
    const purged = await this.deps.source.purgeEventsBefore(cutoff);
    return { purged, cutoff: cutoff.toISOString() };
  }
}

export function createAnalyticsRetentionHandler(service: AnalyticsRetentionService): AnalyticsJobHandler {
  return async (): Promise<void> => {
    await service.purge();
  };
}

export { ANALYTICS_RETENTION_JOB_TYPE };
