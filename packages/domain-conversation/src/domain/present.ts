/**
 * @ktt/domain-conversation / domain / present —— 确定性排序与「3 选 1」呈现（§4.4 / §10.4 / §8）。
 *
 *  - 排序完全确定性：分数降序，同分按 id 升序；数字不由 LLM 生成；
 *  - 供给 ≥3 → 恰好 3 个；1–2 个 → 明确告知「当前仅找到 N 个」（insufficient_supply），不凑数；
 *  - 0 个 → no_result，由编排层走无结果兜底。
 */
import { MAX_CHOICES, type RefinementInstruction } from './intents.ts';
import type { Intent } from './intents-reexport.ts';
import type { ChoiceCandidate, ChoiceReason, ConversationProfile } from '../ports/index.ts';

/** 价格带匹配加权重（确定性，非模型生成）。 */
const PRICE_BAND_BONUS = 5;

function priceBandOf(candidate: ChoiceCandidate): string | null {
  const value = candidate.payload.priceBand;
  return typeof value === 'string' ? value : null;
}

/**
 * v1.0.21：把用户口头偏好（性价比高 / 高档）落到真实字段 price_band 上做稳定排序。
 * 命中目标价格带的候选前置，其余保持原有相对顺序（稳定分区，不打乱同分次序）。
 * 库里没有事实字段的偏好（干净/安静/近）不进入这里 —— 不做任何伪排序。
 */
export function applyPricePreference(
  candidates: readonly ChoiceCandidate[],
  preference: 'budget' | 'premium',
): ChoiceCandidate[] {
  const matched: ChoiceCandidate[] = [];
  const rest: ChoiceCandidate[] = [];
  for (const candidate of candidates) {
    // payload 是 Record<string, unknown>，必须显式收窄后再比较。
    const band = candidate.payload.priceBand;
    if (typeof band === 'string' && band === preference) matched.push(candidate);
    else rest.push(candidate);
  }
  return [...matched, ...rest];
}

export function deterministicRank(
  candidates: readonly ChoiceCandidate[],
  profile: ConversationProfile | null,
): ChoiceCandidate[] {
  const preferred = profile?.priceBand ?? null;
  const scored = candidates.map((candidate) => {
    let score = candidate.score;
    if (preferred && priceBandOf(candidate) === preferred) score += PRICE_BAND_BONUS;
    return { candidate, score };
  });
  scored.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return left.candidate.id.localeCompare(right.candidate.id);
  });
  return scored.map((entry) => entry.candidate);
}

/**
 * 关键词命中资格只对「点名商户」的三个意图生效（§4.4）：search_product 的 query 是商品描述本身，
 * 不是商户名称过滤条件，因此不参与名称资格判定。
 */
const KEYWORD_ELIGIBLE_INTENTS: ReadonlySet<string> = new Set<string>(['find_hotel', 'find_food', 'find_leisure']);

/** 服务端先做 Unicode 首尾空白裁剪；裁剪后为空按「未提供」处理（返回 null）。 */
export function normalizeKeywordQuery(query: unknown): string | null {
  if (typeof query !== 'string') return null;
  const trimmed = query.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function collectKeywordHaystacks(candidate: ChoiceCandidate): string[] {
  const values: string[] = [];
  const push = (input: unknown): void => {
    if (typeof input === 'string') values.push(input);
    else if (Array.isArray(input)) for (const item of input) push(item);
  };
  push(candidate.title);
  const payload = candidate.payload ?? {};
  for (const key of ['displayName', 'display_name', 'legalName', 'legal_name', 'merchantName', 'name', 'matchNames']) {
    push(payload[key]);
  }
  return values;
}

/**
 * §4.4「名称/关键词槽位契约」的布尔资格门（确定性，无 LLM、无 IO）：
 *  - query 缺省（null/undefined/空白）或意图不带名称槽位 → 原样返回，保持既有全品类浏览行为；
 *  - 非空 query → 只保留关键词命中的候选，**不做补足**；命中集合为空时返回空数组，
 *    由调用方的既有 no_result 分支兜底，绝不静默降级为全品类推荐；
 *  - 命中口径与数据层一致（大小写不敏感字面包含、只认名称字段），数据层已判定命中的候选
 *    带 payload.keywordMatched === true 显式标记，避免因本地化标题与查询语言不一致而误剔除。
 */
export function applyKeywordEligibility(
  candidates: readonly ChoiceCandidate[],
  intent: Intent | string,
  query: unknown,
): ChoiceCandidate[] {
  const needle = normalizeKeywordQuery(query);
  if (needle === null || !KEYWORD_ELIGIBLE_INTENTS.has(intent)) return [...candidates];
  const folded = needle.toLowerCase();
  return candidates.filter((candidate) => {
    const marker = (candidate.payload ?? {}).keywordMatched;
    if (marker === true) return true;
    if (marker === false) return false;
    return collectKeywordHaystacks(candidate).some((value) => value.toLowerCase().includes(folded));
  });
}

export interface PresentedChoices {
  choices: ChoiceCandidate[];
  choiceReason: ChoiceReason;
}

export function presentChoices(ranked: readonly ChoiceCandidate[]): PresentedChoices {
  if (ranked.length === 0) return { choices: [], choiceReason: 'no_result' };
  const top = ranked.slice(0, MAX_CHOICES);
  if (ranked.length < MAX_CHOICES) return { choices: top, choiceReason: 'insufficient_supply' };
  return { choices: top, choiceReason: 'normal' };
}

// ─────────────────────────────────────────────────────────────────────────────
// Task 33 / §4.4 refinement 契约：候选快照 + 快照内确定性重筛
// ─────────────────────────────────────────────────────────────────────────────

/** 排序所需的非敏感派生键（只放真实数值，缺失即 null，不做推断）。 */
export interface ChoiceSnapshotEntry {
  id: string;
  /** 原始排序序号（同分/同价时保持稳定顺序）。 */
  orderIndex: number;
  priceFen: number | null;
  distanceMeters: number | null;
}

/**
 * 最近一次成功 choices 响应的候选快照（持久化在 conversation_messages.structured_content，
 * 不新增 DB 字段）：
 *  - businessIntent：快照所属业务意图；
 *  - candidateIds：该轮**全部**合格候选的有序 id（重筛结果的硬边界）；
 *  - shownIds：已展示 id；excludedIds：用户/模型显式排除的 id；
 *  - entries：价格/距离派生键，仅供确定性重排，不含任何用户可见事实。
 */
export interface ChoiceSnapshotView {
  id: string;
  kind: string;
  title: string;
  subtitle: string;
  payload: Record<string, unknown>;
}

export interface ChoiceSnapshot {
  businessIntent: string;
  candidateIds: string[];
  shownIds: string[];
  excludedIds: string[];
  entries: ChoiceSnapshotEntry[];
  /** 工具已返回的候选展示字段（只在同一数据源内复用，重筛时无需二次检索）。 */
  views?: ChoiceSnapshotView[];
}

const PRICE_KEYS = [
  'priceFen',
  'price_fen',
  'unitPriceFen',
  'unit_price_fen',
  'amountFen',
  'amount_fen',
  // 兼容工具直接返回的数值价格（非格式化字符串；无法转成有限数值的一律忽略）。
  'price',
  'unitPrice',
  'unit_price',
  'amount',
];
const DISTANCE_KEYS = ['distanceMeters', 'distance_meters', 'distance_m', 'distanceM'];

function numericField(payload: Record<string, unknown> | undefined, keys: readonly string[]): number | null {
  if (!payload) return null;
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
    if (typeof value === 'string' && value.trim().length > 0) {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
  }
  return null;
}

export function buildChoiceSnapshot(
  businessIntent: string,
  ranked: readonly ChoiceCandidate[],
  shown: readonly ChoiceCandidate[],
  previous?: ChoiceSnapshot | null,
): ChoiceSnapshot {
  const candidateIds = ranked.map((candidate) => candidate.id);
  const entries = ranked.map((candidate, index) => ({
    id: candidate.id,
    orderIndex: index,
    priceFen: numericField(candidate.payload, PRICE_KEYS),
    distanceMeters: numericField(candidate.payload, DISTANCE_KEYS),
  }));
  const shownIds = new Set<string>(previous?.shownIds ?? []);
  for (const candidate of shown) shownIds.add(candidate.id);
  const excludedIds = new Set<string>(previous?.excludedIds ?? []);
  for (const id of previous?.shownIds ?? []) {
    // 已展示项不自动排除：exclude_shown 是显式操作；这里只保留历史显式排除。
    if (!shownIds.has(id)) excludedIds.add(id);
  }
  return {
    businessIntent,
    candidateIds,
    shownIds: [...shownIds].filter((id) => candidateIds.includes(id)),
    excludedIds: [...excludedIds].filter((id) => candidateIds.includes(id)),
    entries,
  };
}

/** 防御式读取：结构非法即视为无快照（回退一次具体澄清，绝不重新检索）。 */
export function readChoiceSnapshot(value: unknown): ChoiceSnapshot | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.businessIntent !== 'string') return null;
  if (!Array.isArray(raw.candidateIds) || !Array.isArray(raw.shownIds) || !Array.isArray(raw.excludedIds)) {
    return null;
  }
  const ids = raw.candidateIds.filter((id): id is string => typeof id === 'string');
  if (ids.length === 0) return null;
  const shown = raw.shownIds.filter((id): id is string => typeof id === 'string');
  const excluded = raw.excludedIds.filter((id): id is string => typeof id === 'string');
  const entriesRaw = Array.isArray(raw.entries) ? raw.entries : [];
  const entries: ChoiceSnapshotEntry[] = entriesRaw.flatMap((entry) => {
    if (entry === null || typeof entry !== 'object') return [];
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== 'string') return [];
    return [
      {
        id: item.id,
        orderIndex: typeof item.orderIndex === 'number' ? item.orderIndex : 0,
        priceFen: typeof item.priceFen === 'number' ? item.priceFen : null,
        distanceMeters: typeof item.distanceMeters === 'number' ? item.distanceMeters : null,
      },
    ];
  });
  const views: ChoiceSnapshotView[] = Array.isArray(raw.views)
    ? raw.views.flatMap((view) => {
        if (view === null || typeof view !== 'object') return [];
        const item = view as Record<string, unknown>;
        if (typeof item.id !== 'string' || typeof item.title !== 'string') return [];
        return [
          {
            id: item.id,
            kind: typeof item.kind === 'string' ? item.kind : 'choice',
            title: item.title,
            subtitle: typeof item.subtitle === 'string' ? item.subtitle : '',
            payload:
              item.payload !== null && typeof item.payload === 'object' && !Array.isArray(item.payload)
                ? (item.payload as Record<string, unknown>)
                : {},
          },
        ];
      })
    : [];
  return { businessIntent: raw.businessIntent, candidateIds: ids, shownIds: shown, excludedIds: excluded, entries, views };
}

/** excludeChoiceIds 必须是 candidateIds 的子集；否则整条 refinement 指令无效。 */
export function isRefinementSubset(snapshot: ChoiceSnapshot, excludeChoiceIds: readonly string[]): boolean {
  const allowed = new Set(snapshot.candidateIds);
  return excludeChoiceIds.every((id) => allowed.has(id));
}

export interface RefinementApplication {
  ids: string[];
  reason: 'refinement' | 'refinement_exhausted';
}

function stableOrder(entries: readonly ChoiceSnapshotEntry[]): ChoiceSnapshotEntry[] {
  return [...entries].sort((left, right) => {
    if (left.orderIndex !== right.orderIndex) return left.orderIndex - right.orderIndex;
    return left.id.localeCompare(right.id);
  });
}

function minShown(entries: readonly ChoiceSnapshotEntry[], key: 'priceFen' | 'distanceMeters'): number | null {
  const values = entries
    .map((entry) => entry[key])
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (values.length === 0) return null;
  return Math.min(...values);
}

/**
 * 在快照内确定性重筛（不新检索、不自动放宽条件）：
 *  - 结果 id 永远是 candidateIds 的子集；
 *  - 「便宜点的 / 近一点的」严格要求优于已展示候选的最近/最低值；无满足项即耗尽；
 *  - 「换一家 / 再看看」= exclude_shown：排除已展示项后按原顺序取最多 3 个；
 *  - 同分（价/距离相同）按原顺序再按 id 升序，保证稳定。
 */
export function applyRefinement(
  snapshot: ChoiceSnapshot,
  instruction: RefinementInstruction,
): RefinementApplication {
  const candidateSet = new Set(snapshot.candidateIds);
  const excluded = new Set(instruction.excludeChoiceIds);
  for (const id of snapshot.excludedIds) excluded.add(id);
  const shown = new Set(snapshot.shownIds);
  const shownEntries = snapshot.entries.filter((entry) => shown.has(entry.id));

  const eligible = (id: string): boolean => candidateSet.has(id) && !excluded.has(id);

  if (instruction.operation === 'exclude_shown') {
    const ids = stableOrder(
      snapshot.entries.filter((entry) => eligible(entry.id) && !shown.has(entry.id)),
    )
      .slice(0, MAX_CHOICES)
      .map((entry) => entry.id);
    return ids.length > 0
      ? { ids, reason: 'refinement' }
      : { ids: [], reason: 'refinement_exhausted' };
  }

  if (instruction.priceDirection === 'lower') {
    const threshold = minShown(shownEntries, 'priceFen');
    const priced = snapshot.entries.filter(
      (entry) =>
        eligible(entry.id) &&
        typeof entry.priceFen === 'number' &&
        (threshold === null || entry.priceFen < threshold),
    );
    if (priced.length === 0) return { ids: [], reason: 'refinement_exhausted' };
    const ids = priced
      .sort((left, right) => {
        const lp = left.priceFen ?? Number.POSITIVE_INFINITY;
        const rp = right.priceFen ?? Number.POSITIVE_INFINITY;
        if (lp !== rp) return lp - rp;
        if (left.orderIndex !== right.orderIndex) return left.orderIndex - right.orderIndex;
        return left.id.localeCompare(right.id);
      })
      .slice(0, MAX_CHOICES)
      .map((entry) => entry.id);
    return { ids, reason: 'refinement' };
  }

  if (instruction.distanceDirection === 'nearer') {
    const threshold = minShown(shownEntries, 'distanceMeters');
    const near = snapshot.entries.filter(
      (entry) =>
        eligible(entry.id) &&
        typeof entry.distanceMeters === 'number' &&
        (threshold === null || entry.distanceMeters < threshold),
    );
    if (near.length === 0) return { ids: [], reason: 'refinement_exhausted' };
    const ids = near
      .sort((left, right) => {
        const ld = left.distanceMeters ?? Number.POSITIVE_INFINITY;
        const rd = right.distanceMeters ?? Number.POSITIVE_INFINITY;
        if (ld !== rd) return ld - rd;
        if (left.orderIndex !== right.orderIndex) return left.orderIndex - right.orderIndex;
        return left.id.localeCompare(right.id);
      })
      .slice(0, MAX_CHOICES)
      .map((entry) => entry.id);
    return { ids, reason: 'refinement' };
  }

  // 无方向的 filter/rerank：仅做「排除已展示」的稳定取后续，绝不重新检索或放宽条件。
  const ids = stableOrder(
    snapshot.entries.filter((entry) => eligible(entry.id) && !shown.has(entry.id)),
  )
    .slice(0, MAX_CHOICES)
    .map((entry) => entry.id);
  return ids.length > 0
    ? { ids, reason: 'refinement' }
    : { ids: [], reason: 'refinement_exhausted' };
}

export function choicesByIds(
  _snapshot: ChoiceSnapshot,
  candidates: readonly ChoiceCandidate[],
  ids: readonly string[],
): ChoiceCandidate[] {
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  return ids.flatMap((id) => {
    const candidate = byId.get(id);
    return candidate ? [candidate] : [];
  });
}

export { numericField as readNumericField };

