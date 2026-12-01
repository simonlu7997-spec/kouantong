/**
 * @ktt/domain-payment / application / reconciliation —— 支付与退款对账（ARCH_SPEC Task 11 / §10.5）
 *
 * 对账是只读核对：数据库事实 vs 支付宝查询结果 vs 分账金额守恒。
 * 不新增任何表（§6.2 DDL 冻结）；差异以报告返回，供运营处理。
 */
import { KttError } from '@ktt/contracts';
import type {
  ClockPort,
  PaymentPort,
  PaymentSplitRepositoryPort,
  PaymentTransactionListFilter,
  PaymentTransactionRepositoryPort,
  PaymentStatus,
} from '../ports/index.ts';

export interface ReconciliationItem {
  paymentNo: string;
  providerTradeNo: string | null;
  purpose: string;
  dbStatus: PaymentStatus;
  providerStatus: string | null;
  dbAmountFen: number;
  providerAmountFen: number | null;
  splitTotalFen: number;
  splitsBalanced: boolean;
  discrepancies: string[];
}

export interface ReconciliationReport {
  checkedAt: string;
  checked: number;
  matched: number;
  mismatched: number;
  items: ReconciliationItem[];
}

export interface ReconciliationDeps {
  transactions: PaymentTransactionRepositoryPort;
  splits: PaymentSplitRepositoryPort;
  provider: PaymentPort;
  clock: ClockPort;
}

const RECONCILABLE_STATUSES: readonly PaymentStatus[] = ['succeeded', 'refund_pending', 'refunded'];

export class ReconciliationService {
  readonly deps: ReconciliationDeps;

  constructor(deps: ReconciliationDeps) {
    this.deps = deps;
  }

  /** 支付对账：金额、状态与分账守恒逐笔核对。 */
  async reconcilePayments(filter: PaymentTransactionListFilter = {}): Promise<ReconciliationReport> {
    const statuses = filter.statuses ?? [...RECONCILABLE_STATUSES];
    const payments = await this.deps.transactions.listForReconciliation({ ...filter, statuses });
    const items: ReconciliationItem[] = [];
    for (const payment of payments) {
      const splits = await this.deps.splits.listByPaymentId(payment.id);
      const splitTotalFen = splits.reduce((sum, row) => sum + row.amountFen, 0);
      const discrepancies: string[] = [];
      let providerStatus: string | null = null;
      let providerAmountFen: number | null = null;
      if (payment.providerTradeNo) {
        try {
          const trade = await this.deps.provider.queryTrade(payment.providerTradeNo);
          providerStatus = trade.status;
          providerAmountFen = trade.amountFen;
          if (trade.amountFen !== payment.amountFen) discrepancies.push('amount_mismatch');
          const expected = payment.status === 'refunded' ? 'refunded' : 'succeeded';
          if (trade.status !== expected) discrepancies.push('status_mismatch');
        } catch (error) {
          discrepancies.push('provider_query_failed');
          providerStatus = 'error:' + (error instanceof Error ? error.message : String(error));
        }
      } else {
        discrepancies.push('missing_provider_trade_no');
      }
      const splitsBalanced = splits.length > 0 && splitTotalFen === payment.amountFen;
      if (!splitsBalanced) discrepancies.push('split_amount_mismatch');
      if (splits.some((row) => row.status === 'failed')) discrepancies.push('split_failed');
      items.push({
        paymentNo: payment.paymentNo,
        providerTradeNo: payment.providerTradeNo,
        purpose: payment.purpose,
        dbStatus: payment.status,
        providerStatus,
        dbAmountFen: payment.amountFen,
        providerAmountFen,
        splitTotalFen,
        splitsBalanced,
        discrepancies,
      });
    }
    return this.summarize(items);
  }

  /** 退款对账：已退款支付单在支付宝侧应处于退款/关闭终态，且退款金额不超过支付金额。 */
  async reconcileRefunds(filter: PaymentTransactionListFilter = {}): Promise<ReconciliationReport> {
    const payments = await this.deps.transactions.listForReconciliation({
      ...filter,
      statuses: filter.statuses ?? ['refund_pending', 'refunded'],
    });
    const items: ReconciliationItem[] = [];
    for (const payment of payments) {
      const splits = await this.deps.splits.listByPaymentId(payment.id);
      const splitTotalFen = splits.reduce((sum, row) => sum + row.amountFen, 0);
      const discrepancies: string[] = [];
      let providerStatus: string | null = null;
      let providerAmountFen: number | null = null;
      const payload = (payment.providerPayload ?? {}) as { refunds?: Array<{ refundAmountFen?: number }> };
      const refunds = payload.refunds ?? [];
      const refundedFen = refunds.reduce((sum, row) => sum + (row.refundAmountFen ?? 0), 0);
      if (refundedFen > payment.amountFen) discrepancies.push('refund_over_amount');
      if (payment.providerTradeNo) {
        try {
          const trade = await this.deps.provider.queryTrade(payment.providerTradeNo);
          providerStatus = trade.status;
          providerAmountFen = trade.amountFen;
        } catch (error) {
          discrepancies.push('provider_query_failed');
          providerStatus = 'error:' + (error instanceof Error ? error.message : String(error));
        }
      } else {
        discrepancies.push('missing_provider_trade_no');
      }
      if (payment.status === 'refunded' && providerStatus !== null && providerStatus !== 'refunded') {
        discrepancies.push('refund_status_mismatch');
      }
      const splitsReversed = splits.every((row) => row.status === 'reversed');
      if (payment.status === 'refunded' && splits.length > 0 && !splitsReversed) {
        discrepancies.push('split_not_reversed');
      }
      items.push({
        paymentNo: payment.paymentNo,
        providerTradeNo: payment.providerTradeNo,
        purpose: payment.purpose,
        dbStatus: payment.status,
        providerStatus,
        dbAmountFen: payment.amountFen,
        providerAmountFen,
        splitTotalFen,
        splitsBalanced: splits.length === 0 || splitTotalFen <= payment.amountFen,
        discrepancies,
      });
    }
    return this.summarize(items);
  }

  private summarize(items: ReconciliationItem[]): ReconciliationReport {
    const mismatched = items.filter((item) => item.discrepancies.length > 0).length;
    return {
      checkedAt: this.deps.clock.now().toISOString(),
      checked: items.length,
      matched: items.length - mismatched,
      mismatched,
      items,
    };
  }
}

export function assertReconciled(report: ReconciliationReport): void {
  if (report.mismatched > 0) {
    throw new KttError('KTT_2503', '对账存在差异', { mismatched: report.mismatched });
  }
}
