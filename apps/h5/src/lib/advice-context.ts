/**
 * @ktt/h5 / lib / advice-context —— 小二哥建议的「本机用户上下文」。
 *
 * A 阶段（规则层个性化）：把过去写死的「人数=2、预算=null、无偏好」换成
 * 该访客自己的输入，并按访客保存在 localStorage（不含任何 PII）。
 *
 * 边界：只存偏好与预算，不存位置、手机号、订单号；读写失败一律回退默认值，
 * 不允许因为存储异常把详情页搞崩。
 */

export interface AdviceContext {
  /** 用餐/入住人数，1–20。 */
  partySize: number;
  /** 单人预算（分）；null 表示不限。 */
  budgetFen: number | null;
  /** 需要停车位（口岸自驾场景）。 */
  needsParking: boolean;
  /** 需要签证材料提醒（跨境旅客）。 */
  needsVisaInfo: boolean;
  /** 司机身份：优先推荐三床房床位（拼床位更省）。 */
  isDriver: boolean;
}

export const ADVICE_CONTEXT_KEY = 'ktt.advice.context.v1';

export const DEFAULT_ADVICE_CONTEXT: AdviceContext = {
  partySize: 2,
  budgetFen: null,
  needsParking: false,
  needsVisaInfo: false,
  isDriver: false,
};

const MAX_PARTY_SIZE = 20;
const MAX_BUDGET_FEN = 10_000_000;

/** 容错解析：脏数据/越界值一律收敛到合法范围。 */
export function sanitizeAdviceContext(raw: unknown): AdviceContext {
  const source = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const party = Number(source.partySize);
  const budget = Number(source.budgetFen);
  return {
    partySize: Number.isFinite(party)
      ? Math.min(MAX_PARTY_SIZE, Math.max(1, Math.round(party)))
      : DEFAULT_ADVICE_CONTEXT.partySize,
    budgetFen:
      Number.isFinite(budget) && budget > 0 ? Math.min(MAX_BUDGET_FEN, Math.round(budget)) : null,
    needsParking: source.needsParking === true,
    needsVisaInfo: source.needsVisaInfo === true,
    isDriver: source.isDriver === true,
  };
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadAdviceContext(): AdviceContext {
  const store = storage();
  if (!store) return { ...DEFAULT_ADVICE_CONTEXT };
  try {
    const raw = store.getItem(ADVICE_CONTEXT_KEY);
    if (!raw) return { ...DEFAULT_ADVICE_CONTEXT };
    return sanitizeAdviceContext(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_ADVICE_CONTEXT };
  }
}

export function saveAdviceContext(context: AdviceContext): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(ADVICE_CONTEXT_KEY, JSON.stringify(sanitizeAdviceContext(context)));
  } catch {
    // 隐私模式/配额满：静默降级，不影响页面。
  }
}

export type BudgetFit = 'within' | 'over' | 'unknown';

/** 预算判断：只做数值比较，不参与任何价格计算。 */
export function budgetFit(totalFen: number, budgetFen: number | null): BudgetFit {
  if (budgetFen === null || !Number.isFinite(totalFen)) return 'unknown';
  return totalFen <= budgetFen ? 'within' : 'over';
}
