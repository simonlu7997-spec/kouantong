/**
 * @ktt/db / repositories / merchant-search-shadow —— Phase 4 语义检索影子差异聚合（只读）。
 *
 * 数据来源：analytics_events 中 event_name='merchant_search_shadow' 的脱敏记录
 * （intent / locale / domain / legacy{treatedAsMerchantName,queryLength} /
 *   semantic{entityTypes,categoryCodes,offeringTermCount,hardFilterKeys,...} / diffKind）。
 * 只有枚举、受控代码与计数，不含原文、商户名、价格、地址、坐标。
 *
 * 返回比率而不是明细，便于直接进看板与灰度判断。
 */
import { sql } from 'kysely';
import type { DbExecutor } from './staff.ts';

export interface MerchantSearchShadowSummary {
  from: string;
  to: string;
  total: number;
  byDiffKind: Array<{ key: string; count: number }>;
  byDomain: Array<{ key: string; count: number }>;
  byLocale: Array<{ key: string; count: number }>;
  /** 旧链路把 query 当店名的比例（分母为全部样本）。 */
  legacyNameRate: number;
  /** 新链路改变实体类型的比例：name_to_category / offering / attribute / mixed。 */
  correctedRate: number;
  /** 新旧一致（unchanged_name）的比例。 */
  unchangedRate: number;
  /** 解析降级或异常的样本比例。 */
  degradedRate: number;
  /** 带硬条件的样本比例（hardFilterKeys 非空）。 */
  hardFilterRetainedRate: number;
  /**
   * 用户确实给了实体短语、但新解析完全无命中的条数（真正可能表示解析退化）。
   * 纯浏览（没给 term）的 new_no_match 不计入。
   */
  newNoMatchWithQuery: number;
}

function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  return Number(value);
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : Number((numerator / denominator).toFixed(4));
}

export class KyselyMerchantSearchShadowRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async summarize(fromIso: string, toIso: string): Promise<MerchantSearchShadowSummary> {
    const base = () =>
      this.db
        .selectFrom('analytics_events')
        .where('event_name', '=', 'merchant_search_shadow')
        .where(sql<boolean>`occurred_at >= ${fromIso}::date`)
        .where(sql<boolean>`occurred_at < (${toIso}::date + interval '1 day')`);

    const groupBy = async (expr: string): Promise<Array<{ key: string; count: number }>> => {
      const rows = await base()
        .select([sql<string>`${sql.raw(expr)}`.as('key'), sql<string>`count(*)::text`.as('count')])
        .groupBy(sql`${sql.raw(expr)}`)
        .orderBy(sql`count(*)`, 'desc')
        .execute();
      return rows.map((row: { key: string | number; count: string | number }) => ({
        key: String(row.key),
        count: toNumber(row.count),
      }));
    };

    const totalRow = await base().select(sql<string>`count(*)::text`.as('count')).executeTakeFirst();
    const total = toNumber(totalRow?.count);

    const counts = await base()
      .select([
        sql<string>`count(*) filter (where properties->'legacy'->>'treatedAsMerchantName' = 'true')::text`.as('legacy_name'),
        sql<string>`count(*) filter (where properties->>'diffKind' in ('name_to_category','name_to_offering','name_to_attribute','mixed'))::text`.as('corrected'),
        sql<string>`count(*) filter (where properties->>'diffKind' = 'unchanged_name')::text`.as('unchanged'),
        sql<string>`count(*) filter (where properties->'semantic'->>'degraded' = 'true')::text`.as('degraded'),
        sql<string>`count(*) filter (where properties->>'diffKind' = 'new_no_match' and properties->'legacy'->>'treatedAsMerchantName' = 'true')::text`.as('new_no_match_with_query'),
        sql<string>`count(*) filter (where jsonb_array_length(coalesce(properties->'semantic'->'hardFilterKeys', '[]'::jsonb)) > 0)::text`.as('hard_filter'),
      ])
      .executeTakeFirst();

    return {
      from: fromIso,
      to: toIso,
      total,
      byDiffKind: await groupBy("properties->>'diffKind'"),
      byDomain: await groupBy("properties->>'domain'"),
      byLocale: await groupBy("properties->>'locale'"),
      legacyNameRate: ratio(toNumber(counts?.legacy_name), total),
      correctedRate: ratio(toNumber(counts?.corrected), total),
      unchangedRate: ratio(toNumber(counts?.unchanged), total),
      degradedRate: ratio(toNumber(counts?.degraded), total),
      hardFilterRetainedRate: ratio(toNumber(counts?.hard_filter), total),
      newNoMatchWithQuery: toNumber(counts?.new_no_match_with_query),
    };
  }
}
