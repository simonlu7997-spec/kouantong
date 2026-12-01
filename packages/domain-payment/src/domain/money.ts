/**
 * @ktt/domain-payment / domain / money —— 金额拆分与尾差规则（ARCH_SPEC §6.3 规则 7 / §10.5）
 * 所有金额为人民币分（整数）；禁止浮点运算金额。
 * 规则：平台佣金/履约费各自“向下取整到分”，剩余全部归主商家（尾差归主商家）。
 */
import { KttError } from '@ktt/contracts';
import type { SplitPlan, SplitPlanEntry, SplitRecipientType } from '../ports/index.ts';

export interface SplitComputationInput {
  amountFen: number;
  /** 平台协调/佣金：显式金额优先；否则按 commissionRate 向下取整。 */
  platformFen?: number | null;
  commissionRate?: number | null;
  /** 履约方金额（代搜场景）；默认 0。 */
  fulfillerFen?: number | null;
  merchantAccountRef: string;
  platformAccountRef: string;
  fulfillerAccountRef?: string | null;
}

export interface SplitComputation {
  merchantFen: number;
  platformFen: number;
  fulfillerFen: number;
  totalFen: number;
}

export function computeSplitAmounts(input: SplitComputationInput): SplitComputation {
  const amountFen = input.amountFen;
  if (!Number.isInteger(amountFen) || amountFen < 0) {
    throw new KttError('KTT_1000', '支付金额必须为非负整数分', { amountFen });
  }
  const rate = input.commissionRate ?? 0;
  if (rate < 0 || rate > 1) {
    throw new KttError('KTT_1000', '费率必须在 0..1 之间', { commissionRate: rate });
  }
  const platformFen = input.platformFen ?? Math.floor(amountFen * rate);
  const fulfillerFen = input.fulfillerFen ?? 0;
  if (!Number.isInteger(platformFen) || platformFen < 0) {
    throw new KttError('KTT_1000', '平台佣金必须为非负整数分', { platformFen });
  }
  if (!Number.isInteger(fulfillerFen) || fulfillerFen < 0) {
    throw new KttError('KTT_1000', '履约方金额必须为非负整数分', { fulfillerFen });
  }
  const merchantFen = amountFen - platformFen - fulfillerFen;
  if (merchantFen < 0) {
    throw new KttError('KTT_1000', '分账金额之和不得超过支付金额', {
      amountFen,
      platformFen,
      fulfillerFen,
    });
  }
  return { merchantFen, platformFen, fulfillerFen, totalFen: amountFen };
}

export function buildSplitPlan(input: SplitComputationInput): SplitPlan {
  const amounts = computeSplitAmounts(input);
  const entries: SplitPlanEntry[] = [];
  if (amounts.merchantFen > 0) {
    entries.push({
      recipientType: 'merchant',
      recipientAccountRef: input.merchantAccountRef,
      amountFen: amounts.merchantFen,
    });
  }
  if (amounts.platformFen > 0) {
    entries.push({
      recipientType: 'platform',
      recipientAccountRef: input.platformAccountRef,
      amountFen: amounts.platformFen,
    });
  }
  if (amounts.fulfillerFen > 0) {
    if (!input.fulfillerAccountRef) {
      throw new KttError('KTT_1000', '存在履约方金额时必须提供履约方账户', {});
    }
    entries.push({
      recipientType: 'fulfiller',
      recipientAccountRef: input.fulfillerAccountRef,
      amountFen: amounts.fulfillerFen,
    });
  }
  return { entries };
}

/** 校验计划金额之和等于支付金额（§10.5：支付金额 = 主商家 + 平台 + 履约方）。 */
export function assertSplitPlanBalanced(plan: SplitPlan, amountFen: number): void {
  const total = plan.entries.reduce((sum, entry) => sum + entry.amountFen, 0);
  if (total !== amountFen) {
    throw new KttError('KTT_1000', '分账计划金额之和与支付金额不一致', { amountFen, total });
  }
  for (const entry of plan.entries) {
    if (!Number.isInteger(entry.amountFen) || entry.amountFen < 0) {
      throw new KttError('KTT_1000', '分账金额必须为非负整数分', { entry });
    }
  }
}

export function splitAmountsByRecipient(plan: SplitPlan): Record<SplitRecipientType, number> {
  const result: Record<SplitRecipientType, number> = { merchant: 0, platform: 0, fulfiller: 0 };
  for (const entry of plan.entries) result[entry.recipientType] += entry.amountFen;
  return result;
}
