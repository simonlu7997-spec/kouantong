/**
 * @ktt/db / repositories / jd-union-order —— 京东联盟订单行（返点对账）。
 *
 * 数据来源：jd.union.open.order.row.query（窗口 ≤ 1 小时）。
 * 唯一键 (order_id, sku_id)：同一订单同一 SKU 只保留一行，重复同步为幂等 upsert。
 */
import type { Kysely } from 'kysely';
import type { Database } from '../types.ts';

export interface JdUnionOrderRowInput {
  orderId: string;
  skuId: string;
  skuName: string | null;
  skuNum: number;
  validCode: number | null;
  orderTime: Date | null;
  finishTime: Date | null;
  payMonth: string | null;
  commissionRate: number | null;
  estimateCosPriceFen: number | null;
  estimateFeeFen: number | null;
  actualCosPriceFen: number | null;
  actualFeeFen: number | null;
  raw: Record<string, unknown>;
}

export interface JdUnionOrderRowRecord extends JdUnionOrderRowInput {
  id: string;
  syncedAt: Date;
}

export interface JdUnionOrderSummary {
  rowCount: number;
  orderCount: number;
  estimateFeeFen: number;
  actualFeeFen: number;
}

function toFenOrNull(value: string | null): number | null {
  if (value === null) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export class KyselyJdUnionOrderRepository {
  /**
   * 注意：不要用「构造函数参数属性」写法（constructor(private readonly db)），
   * 生产用 Node 的类型擦除不支持该语法，会在启动时报 ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX。
   */
  private readonly db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  async upsertMany(rows: JdUnionOrderRowInput[]): Promise<number> {
    if (rows.length === 0) return 0;
    for (const row of rows) {
      await this.db
        .insertInto('jd_union_order_rows')
        .values({
          order_id: row.orderId,
          sku_id: row.skuId,
          sku_name: row.skuName,
          sku_num: row.skuNum,
          valid_code: row.validCode,
          order_time: row.orderTime,
          finish_time: row.finishTime,
          pay_month: row.payMonth,
          commission_rate: row.commissionRate,
          estimate_cos_price_fen: row.estimateCosPriceFen,
          estimate_fee_fen: row.estimateFeeFen,
          actual_cos_price_fen: row.actualCosPriceFen,
          actual_fee_fen: row.actualFeeFen,
          raw: row.raw as never,
          updated_at: new Date(),
        })
        .onConflict((oc) =>
          oc.columns(['order_id', 'sku_id']).doUpdateSet((eb) => ({
            sku_name: eb.ref('excluded.sku_name'),
            sku_num: eb.ref('excluded.sku_num'),
            valid_code: eb.ref('excluded.valid_code'),
            order_time: eb.ref('excluded.order_time'),
            finish_time: eb.ref('excluded.finish_time'),
            pay_month: eb.ref('excluded.pay_month'),
            commission_rate: eb.ref('excluded.commission_rate'),
            estimate_cos_price_fen: eb.ref('excluded.estimate_cos_price_fen'),
            estimate_fee_fen: eb.ref('excluded.estimate_fee_fen'),
            actual_cos_price_fen: eb.ref('excluded.actual_cos_price_fen'),
            actual_fee_fen: eb.ref('excluded.actual_fee_fen'),
            raw: eb.ref('excluded.raw'),
            synced_at: new Date(),
            updated_at: new Date(),
          })),
        )
        .execute();
    }
    return rows.length;
  }

  async list(input: {
    from?: Date;
    to?: Date;
    limit: number;
    offset: number;
  }): Promise<{ items: JdUnionOrderRowRecord[]; total: number }> {
    let base = this.db.selectFrom('jd_union_order_rows');
    let counter = this.db.selectFrom('jd_union_order_rows').select((eb) => eb.fn.countAll<string>().as('count'));
    if (input.from) {
      base = base.where('order_time', '>=', input.from);
      counter = counter.where('order_time', '>=', input.from);
    }
    if (input.to) {
      base = base.where('order_time', '<=', input.to);
      counter = counter.where('order_time', '<=', input.to);
    }
    const rows = await base
      .selectAll()
      .orderBy('order_time', 'desc')
      .orderBy('id', 'desc')
      .limit(input.limit)
      .offset(input.offset)
      .execute();
    const countRow = await counter.executeTakeFirst();
    return {
      items: rows.map((row) => ({
        id: row.id,
        orderId: row.order_id,
        skuId: row.sku_id,
        skuName: row.sku_name,
        skuNum: Number(row.sku_num),
        validCode: row.valid_code,
        orderTime: row.order_time,
        finishTime: row.finish_time,
        payMonth: row.pay_month,
        commissionRate: row.commission_rate === null ? null : Number(row.commission_rate),
        estimateCosPriceFen: toFenOrNull(row.estimate_cos_price_fen),
        estimateFeeFen: toFenOrNull(row.estimate_fee_fen),
        actualCosPriceFen: toFenOrNull(row.actual_cos_price_fen),
        actualFeeFen: toFenOrNull(row.actual_fee_fen),
        raw: (row.raw ?? {}) as Record<string, unknown>,
        syncedAt: row.synced_at,
      })),
      total: Number(countRow?.count ?? 0),
    };
  }

  /** 汇总：按行数/订单数/预估佣金/实际佣金。金额单位为分。 */
  async summary(input: { from?: Date; to?: Date }): Promise<JdUnionOrderSummary> {
    let query = this.db
      .selectFrom('jd_union_order_rows')
      .select((eb) => [
        eb.fn.countAll<string>().as('row_count'),
        eb.fn.count<string>('order_id').distinct().as('order_count'),
        eb.fn.sum<string>('estimate_fee_fen').as('estimate_fee'),
        eb.fn.sum<string>('actual_fee_fen').as('actual_fee'),
      ]);
    if (input.from) query = query.where('order_time', '>=', input.from);
    if (input.to) query = query.where('order_time', '<=', input.to);
    const row = await query.executeTakeFirst();
    return {
      rowCount: Number(row?.row_count ?? 0),
      orderCount: Number(row?.order_count ?? 0),
      estimateFeeFen: Number(row?.estimate_fee ?? 0),
      actualFeeFen: Number(row?.actual_fee ?? 0),
    };
  }
}
