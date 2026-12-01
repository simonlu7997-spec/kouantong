/**
 * @ktt/db / repositories / detail-lead-retention —— 详情页留资过期清理（T18 缺口修复）。
 *
 * 两张留资表（product_search_leads / merchant_consultation_leads）都有 expires_at，
 * 但此前没有作业去执行。本仓储提供幂等清扫：到期未处理的线索置 expired 并清空密文联系方式。
 * 只去标识化，不删除线索行，保留统计口径。
 */
import type { DbExecutor } from './staff.ts';

export interface DetailLeadRetentionResult {
  expiredProductLeads: number;
  expiredMerchantLeads: number;
}

export class KyselyDetailLeadRetentionRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  /** 幂等：已 expired 的行不会被重复计入。 */
  async sweepExpired(input: { now: Date; batchLimit: number }): Promise<DetailLeadRetentionResult> {
    const product = await this.db
      .updateTable('product_search_leads')
      .set({ status: 'expired', contact_phone_ciphertext: null, updated_at: input.now })
      .where('status', 'in', ['new', 'contacted'])
      .where('expires_at', '<=', input.now)
      .executeTakeFirst();

    const merchant = await this.db
      .updateTable('merchant_consultation_leads')
      .set({ status: 'expired', contact_phone_ciphertext: null, updated_at: input.now })
      .where('status', 'in', ['new', 'contacted'])
      .where('expires_at', '<=', input.now)
      .executeTakeFirst();

    return {
      expiredProductLeads: Number(product.numUpdatedRows ?? 0),
      expiredMerchantLeads: Number(merchant.numUpdatedRows ?? 0),
    };
  }
}
