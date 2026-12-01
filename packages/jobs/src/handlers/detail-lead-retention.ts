/**
 * @ktt/jobs / handlers / detail-lead-retention —— 详情页留资过期清理。
 *
 * 语义：把 expires_at <= now() 且仍为 new/contacted 的留资置为 expired，
 * 并清空加密联系方式。幂等：重复执行第二次计数为 0。
 * 不删除线索行，保留统计与审计口径。
 */
import type { ClockPort } from '../ports/index.ts';

export const DETAIL_LEAD_RETENTION_JOB_TYPE = 'detail.lead.retention';

export interface DetailLeadRetentionPort {
  sweepExpired(input: { now: Date; batchLimit: number }): Promise<{
    expiredProductLeads: number;
    expiredMerchantLeads: number;
  }>;
}

export interface DetailLeadRetentionDeps {
  retention: DetailLeadRetentionPort;
  clock?: ClockPort;
  batchLimit?: number;
  onSweep?: (
    result: { expiredProductLeads: number; expiredMerchantLeads: number },
    at: Date,
  ) => void;
}

export interface DetailLeadRetentionHandler {
  (payload: unknown): Promise<void>;
  run(): Promise<{ expiredProductLeads: number; expiredMerchantLeads: number }>;
}

export function createDetailLeadRetentionHandler(
  deps: DetailLeadRetentionDeps,
): DetailLeadRetentionHandler {
  const run = async (): Promise<{ expiredProductLeads: number; expiredMerchantLeads: number }> => {
    const now = deps.clock?.now() ?? new Date();
    const result = await deps.retention.sweepExpired({ now, batchLimit: deps.batchLimit ?? 1000 });
    deps.onSweep?.(result, now);
    return result;
  };
  const handler = async (): Promise<void> => {
    await run();
  };
  return Object.assign(handler, { run });
}
