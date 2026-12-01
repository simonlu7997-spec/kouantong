/**
 * @ktt/db / repositories / xiaoer-shadow —— 智能层 v1 §7.6 影子决策聚合（只读）。
 *
 * 数据来自 analytics_events 中 event_name='xiaoer_shadow_decision' 的脱敏记录：
 * 只有 act / decisionCode / locale / confidence / missingCount / 来源标记，
 * 不含原文、手机号、坐标或完整地址。返回比率而不是明细，便于直接进看板。
 */
import { sql } from 'kysely';
import type { DbExecutor } from './staff.ts';

export interface ShadowDecisionSummary {
  from: string;
  to: string;
  total: number;
  byAct: Array<{ key: string; count: number }>;
  byDecisionCode: Array<{ key: string; count: number }>;
  byLocale: Array<{ key: string; count: number }>;
  /** act 来自模型选择的比例。 */
  actSourceModelRate: number;
  /** 决策码由模型给出的比例。 */
  codeSourceModelRate: number;
  /** 模型码与确定性推导一致的比例；模型没给码时为 null。 */
  codeAgreementRate: number | null;
  /** 置信度 < 0.55 的比例。 */
  lowConfidenceRate: number;
  averageConfidence: number | null;
  missingCountHistogram: Array<{ key: number; count: number }>;
  /** 带新口径字段（taskCompleted 等）的样本数；老记录不参与这四项比率。 */
  metricsSample: number;
  /** 到达决策点的比例（有候选可看 / 可交接）。 */
  taskCompletionRate: number;
  /** 到达决策点时的平均轮次（successful-turns-to-task）。 */
  averageTurnsToDecision: number | null;
  /** 重复追问已问过槽位的比例。 */
  repeatedClarificationRate: number;
  /** 用户改写已有槽位的比例（关键槽位修正率）。 */
  slotCorrectionRate: number;
  /** 发出 handoff 的比例。 */
  handoffRate: number;
  /** 被点击打开的 handoff 数（按 handoffId 去重）。 */
  handoffsOpened: number;
  /** 打开后出现「业务动作不确定」的 handoff 数。 */
  handoffsFailed: number;
  /** 错误 handoff 率 = failed / opened（分母为 0 时为 null）。 */
  errorHandoffRate: number | null;
}

function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  return Number(value);
}

export class KyselyXiaoerShadowRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async summarize(fromIso: string, toIso: string): Promise<ShadowDecisionSummary> {
    const base = () =>
      this.db
        .selectFrom('analytics_events')
        .where('event_name', '=', 'xiaoer_shadow_decision')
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

    const rates = await base()
      .select([
        sql<string>`count(*) filter (where properties->>'actSource' = 'model')::text`.as('act_model'),
        sql<string>`count(*) filter (where properties->>'codeSource' = 'model')::text`.as('code_model'),
        sql<string>`count(*) filter (where properties->>'codeSource' = 'model' and properties->>'codeMatchedDerived' = 'true')::text`.as('code_agree'),
        sql<string>`count(*) filter (where (properties->>'confidence')::numeric < 0.55)::text`.as('low_conf'),
        sql<string>`avg((properties->>'confidence')::numeric)`.as('avg_conf'),
        sql<string>`count(*) filter (where properties->>'taskCompleted' = 'true')::text`.as('task_done'),
        sql<string>`avg((properties->>'turnIndex')::numeric) filter (where properties->>'taskCompleted' = 'true')`.as('avg_turns'),
        sql<string>`count(*) filter (where properties->>'repeatedClarification' = 'true')::text`.as('repeat_clarify'),
        sql<string>`count(*) filter (where properties->>'slotCorrected' = 'true')::text`.as('slot_corrected'),
        sql<string>`count(*) filter (where properties->>'handoffIssued' = 'true')::text`.as('handoff'),
      ])
      .executeTakeFirst();

    const metricsRow = await base()
      .select(sql<string>`count(*) filter (where properties ? 'taskCompleted')::text`.as('n'))
      .executeTakeFirst();
    const metricsSample = toNumber(metricsRow?.n);

    const actModel = toNumber(rates?.act_model);
    const codeModel = toNumber(rates?.code_model);
    const codeAgree = toNumber(rates?.code_agree);
    const lowConfidence = toNumber(rates?.low_conf);
    const averageConfidence =
      rates?.avg_conf === null || rates?.avg_conf === undefined ? null : Number(rates.avg_conf);

    const ratio = (numerator: number, denominator: number): number =>
      denominator === 0 ? 0 : Number((numerator / denominator).toFixed(4));

    // 「错误 handoff 率」的分子：交接打开后出现业务动作不确定。
    // 关联键 handoffId 由 H5 在点击交接时生成并透传到目标页的埋点。
    const distinctHandoffIds = async (eventName: string): Promise<Set<string>> => {
      const rows = await this.db
        .selectFrom('analytics_events')
        .select(sql<string>`properties->>'handoffId'`.as('handoff_id'))
        .where('event_name', '=', eventName)
        .where(sql<boolean>`properties ? 'handoffId'`)
        .where(sql<boolean>`occurred_at >= ${fromIso}::date`)
        .where(sql<boolean>`occurred_at < (${toIso}::date + interval '1 day')`)
        .groupBy(sql`properties->>'handoffId'`)
        .execute();
      return new Set(rows.map((row) => String(row.handoff_id)).filter((value) => value.length > 0));
    };
    const openedIds = await distinctHandoffIds('handoff_opened');
    // 错误信号两类：业务动作不确定，或页面打开后是空预览。
    const uncertainIds = await distinctHandoffIds('business_action_uncertain');
    const emptyIds = await distinctHandoffIds('preview_empty');
    const failedIds = new Set<string>([...uncertainIds, ...emptyIds]);
    const handoffsFailed = [...failedIds].filter((id) => openedIds.has(id)).length;

    return {
      from: fromIso,
      to: toIso,
      total,
      byAct: await groupBy(`coalesce(properties->>'act','unknown')`),
      byDecisionCode: await groupBy(`coalesce(properties->>'decisionCode','unknown')`),
      byLocale: await groupBy(`coalesce(properties->>'locale', locale::text)`),
      actSourceModelRate: ratio(actModel, total),
      codeSourceModelRate: ratio(codeModel, total),
      codeAgreementRate: codeModel === 0 ? null : ratio(codeAgree, codeModel),
      lowConfidenceRate: ratio(lowConfidence, total),
      averageConfidence: averageConfidence === null ? null : Number(averageConfidence.toFixed(4)),
      missingCountHistogram: (await groupBy(`coalesce(properties->>'missingCount','0')`)).map((row) => ({
        key: Number(row.key),
        count: row.count,
      })),
      metricsSample,
      // 四项任务指标只用「带新口径字段」的样本做分母，避免老记录稀释。
      taskCompletionRate: ratio(toNumber(rates?.task_done), metricsSample),
      averageTurnsToDecision:
        rates?.avg_turns === null || rates?.avg_turns === undefined ? null : Number(Number(rates.avg_turns).toFixed(2)),
      repeatedClarificationRate: ratio(toNumber(rates?.repeat_clarify), metricsSample),
      slotCorrectionRate: ratio(toNumber(rates?.slot_corrected), metricsSample),
      handoffRate: ratio(toNumber(rates?.handoff), metricsSample),
      handoffsOpened: openedIds.size,
      handoffsFailed,
      errorHandoffRate: openedIds.size === 0 ? null : Number((handoffsFailed / openedIds.size).toFixed(4)),
    };
  }
}
