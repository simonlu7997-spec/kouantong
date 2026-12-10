/**
 * @ktt/api / services / jd-union-order-sync —— 京东联盟订单行每日补拉（返点对账）。
 *
 * 官方限制：jd.union.open.order.row.query 单次查询窗口 ≤ 1 小时（453）。
 * 策略：每天 04:00（服务器本地时间）按 55 分钟切窗，补拉最近 24 小时；
 *      以 (order_id, sku_id) 唯一键覆盖 upsert，逐步收敛订单状态与最终佣金。
 */
import type { JobHandler } from '@ktt/jobs';
import { RealJdUnionOrderProvider } from '@ktt/adapters';
import type { KyselyJdUnionOrderRepository } from '@ktt/db';

export const JD_UNION_ORDER_SYNC_JOB_TYPE = 'jd-union-order-sync';
/** 每天定点执行的小时（服务器本地时间）。 */
export const JD_UNION_ORDER_SYNC_HOUR = 4;
/** 单次补拉默认回溯小时数。 */
export const JD_UNION_ORDER_SYNC_LOOKBACK_HOURS = 24;

const WINDOW_MS = 55 * 60 * 1000;
const PAGE_SIZE = 20;

export interface JdUnionOrderSyncDeps {
  repository: KyselyJdUnionOrderRepository;
  /** App Key/Secret 缺失时为 null：任务显式失败，不伪造「已同步」。 */
  credentials: { gatewayUrl: string; appKey: string; appSecret: string } | null;
  logger?: {
    info: (obj: unknown, msg?: string) => void;
    error: (obj: unknown, msg?: string) => void;
  };
}

export function createJdUnionOrderSyncHandler(deps: JdUnionOrderSyncDeps): JobHandler {
  return async (payload) => {
    if (!deps.credentials) {
      throw new Error('京东联盟 App Key/Secret 未配置，订单行同步不执行');
    }
    const input = (payload ?? {}) as { lookbackHours?: number };
    const lookbackHours = Math.min(
      Math.max(Number(input.lookbackHours ?? JD_UNION_ORDER_SYNC_LOOKBACK_HOURS), 1),
      24,
    );
    const provider = new RealJdUnionOrderProvider(deps.credentials);
    const end = new Date();
    const start = new Date(end.getTime() - lookbackHours * 60 * 60 * 1000);

    let windows = 0;
    let fetched = 0;
    let upserted = 0;
    let cursor = start.getTime();
    while (cursor < end.getTime()) {
      const windowEnd = Math.min(cursor + WINDOW_MS, end.getTime());
      const from = new Date(cursor);
      const to = new Date(windowEnd);
      windows += 1;
      let pageIndex = 1;
      for (;;) {
        const result = await provider.fetchRows({
          startTime: from,
          endTime: to,
          pageIndex,
          pageSize: PAGE_SIZE,
        });
        fetched += result.rows.length;
        if (result.rows.length > 0) {
          upserted += await deps.repository.upsertMany(result.rows);
        }
        if (result.rows.length < PAGE_SIZE || pageIndex >= 50) break;
        pageIndex += 1;
      }
      cursor = windowEnd;
    }

    deps.logger?.info(
      { lookbackHours, windows, fetched, upserted, from: start.toISOString(), to: end.toISOString() },
      '京东联盟订单行补拉完成',
    );
  };
}
