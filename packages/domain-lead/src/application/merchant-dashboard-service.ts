/**
 * @ktt/domain-lead / application / merchant-dashboard-service —— 商家看板聚合（ARCH_SPEC Task 17 / §7.4）。
 *
 * 口径：views = merchant_result_viewed 计数；leads/effectiveLeads = 线索计数；
 * orders = 住宿（排除 cancelled/expired）+ 代搜（排除 cancelled）；
 * conversionRate = leads / views（分母 0 视为 0），与 §1.5 的「lead_created / merchant_result_viewed」一致。
 * 数据延迟 ≤15 分钟：首版本地直读，dataDelayedMinutes 报告 0。
 */
import type {
  ClockPort,
  LeadRepositoryPort,
  MerchantDashboardRepositoryPort,
  MerchantDirectoryPort,
} from '../ports/index.ts';
import { KttError } from '@ktt/contracts';

export interface MerchantDashboardServiceDeps {
  merchants: MerchantDirectoryPort;
  leads: LeadRepositoryPort;
  dashboard: MerchantDashboardRepositoryPort;
  clock: ClockPort;
}

export interface MerchantDashboardSummary {
  views: number;
  leads: number;
  effectiveLeads: number;
  orders: number;
  conversionRate: number;
  dataDelayedMinutes: number;
}

/** from/to 为 YYYY-MM-DD（含端点，按 UTC 日界）。 */
function dayStart(date: string): Date {
  return new Date(date + 'T00:00:00.000Z');
}

function dayEnd(date: string): Date {
  return new Date(date + 'T23:59:59.999Z');
}

export class MerchantDashboardService {
  readonly deps: MerchantDashboardServiceDeps;

  constructor(deps: MerchantDashboardServiceDeps) {
    this.deps = deps;
  }

  /** GET /merchant/dashboard。 */
  async summary(input: { merchantId: string; from: string; to: string }): Promise<MerchantDashboardSummary> {
    const merchant = await this.deps.merchants.findById(input.merchantId);
    if (!merchant || merchant.status === 'archived') throw new KttError('KTT_1003', '商家不存在');
    const from = dayStart(input.from);
    const to = dayEnd(input.to);
    if (from.getTime() > to.getTime()) throw new KttError('KTT_1000', 'from 晚于 to');

    const [views, leads, orders] = await Promise.all([
      this.deps.dashboard.countViews({ merchantId: input.merchantId, from, to }),
      this.deps.leads.summaryByMerchant({ merchantId: input.merchantId, from, to }),
      this.deps.dashboard.countOrders({ merchantId: input.merchantId, from, to }),
    ]);
    const conversionRate = views > 0 ? Math.min(leads.leads / views, 1) : 0;
    return {
      views,
      leads: leads.leads,
      effectiveLeads: leads.effectiveLeads,
      orders,
      conversionRate,
      dataDelayedMinutes: 0,
    };
  }
}
