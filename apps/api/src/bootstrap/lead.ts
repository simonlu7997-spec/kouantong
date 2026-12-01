/**
 * @ktt/api / bootstrap/lead —— 餐饮休闲、线索与商家看板用例装配（ARCH_SPEC Task 17 / §4.3 规则 3/5）。
 */
import type { Env } from '@ktt/config';
import type { Repositories } from '@ktt/db';
import {
  LeadSearchService,
  LeadService,
  MerchantDashboardService,
  systemClock,
  type MerchantDirectoryPort,
} from '@ktt/domain-lead';

export interface LeadUseCases {
  leads: LeadService;
  search: LeadSearchService;
  dashboard: MerchantDashboardService;
}

export function buildLeadUseCases(input: { env: Env; repositories: Repositories }): LeadUseCases {
  const { repositories } = input;
  const clock = systemClock;
  const ids = { next: () => crypto.randomUUID() };

  const merchants: MerchantDirectoryPort = {
    findById: (id) => repositories.merchants.findById(id),
    list: (filter) => repositories.merchants.list(filter),
    listTranslations: (id) => repositories.merchants.listTranslations(id),
  };

  return {
    // P2-15：线索写入前校验 conversationId 归属。
    leads: new LeadService({
      leads: repositories.leads,
      merchants,
      conversations: repositories.conversations,
      clock,
      ids,
    }),
    search: new LeadSearchService({ merchants }),
    dashboard: new MerchantDashboardService({
      merchants,
      leads: repositories.leads,
      dashboard: repositories.merchantDashboard,
      clock,
    }),
  };
}
