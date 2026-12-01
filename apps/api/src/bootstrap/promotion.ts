/**
 * @ktt/api / bootstrap / promotion —— 推广用例装配（ARCH_SPEC_redesign_v2 §5.1.3）
 */
import type { Repositories } from '@ktt/db';
import { PromotionService } from '@ktt/domain-promotion';

export type PromotionUseCases = PromotionService;

export function buildPromotionUseCases(input: { repositories: Repositories }): PromotionService {
  return new PromotionService({
    promotions: input.repositories.promotions,
    audit: input.repositories.auditLogs,
    clock: () => new Date(),
  });
}
