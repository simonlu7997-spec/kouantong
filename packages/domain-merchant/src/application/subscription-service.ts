/**
 * @ktt/domain-merchant / application / subscription-service —— 商家订阅 CRUD（ARCH_SPEC §6.2 / §7.4）
 */
import { KttError } from '@ktt/contracts';
import { SUBSCRIPTION_PLANS, type SubscriptionPlan } from '../domain/catalog.ts';
import type { ClockPort, SubscriptionRecord, SubscriptionRepositoryPort } from '../ports/index.ts';

export interface SubscriptionDeps {
  subscriptions: SubscriptionRepositoryPort;
  clock: ClockPort;
}

const DAY_MS = 86400000;

export class SubscriptionService {
  readonly deps: SubscriptionDeps;

  constructor(deps: SubscriptionDeps) {
    this.deps = deps;
  }

  async getActive(input: { merchantId: string }): Promise<SubscriptionRecord | null> {
    return this.deps.subscriptions.findActive(input.merchantId, this.deps.clock.now());
  }

  async list(input: { merchantId: string }): Promise<SubscriptionRecord[]> {
    return this.deps.subscriptions.listByMerchant(input.merchantId);
  }

  /** 新建订阅：按套餐定价，默认生效 30 天。 */
  async create(input: { merchantId: string; planCode: string }): Promise<SubscriptionRecord> {
    const plan = this.resolvePlan(input.planCode);
    const now = this.deps.clock.now();
    return this.deps.subscriptions.create({
      merchantId: input.merchantId,
      planCode: plan.code,
      startsAt: now,
      endsAt: new Date(now.getTime() + plan.periodDays * DAY_MS),
      amountFen: plan.amountFen,
      status: 'active',
    });
  }

  /** 取消订阅（幂等）。 */
  async cancel(input: { merchantId: string; subscriptionId: string }): Promise<SubscriptionRecord> {
    const existing = await this.deps.subscriptions.listByMerchant(input.merchantId);
    const target = existing.find((subscription) => subscription.id === input.subscriptionId);
    if (!target) throw new KttError('KTT_1003', '订阅不存在');
    if (target.status === 'cancelled') return target;
    const updated = await this.deps.subscriptions.updateStatus(target.id, 'cancelled');
    if (!updated) throw new KttError('KTT_1003', '订阅不存在');
    return updated;
  }

  private resolvePlan(planCode: string): SubscriptionPlan {
    const plan = (SUBSCRIPTION_PLANS as Record<string, SubscriptionPlan | undefined>)[planCode];
    if (!plan) throw new KttError('KTT_1000', '未知订阅套餐', { planCode });
    return plan;
  }
}
