/**
 * @ktt/domain-conversation / domain / composer-policy —— 何时值得调用 Grounded Composer。
 *
 * 取舍（与陆浩确认）：不是"有候选就生成一段话"，而是只在
 *  - 用户明确要求比较（refine_choices 或含比较词），或
 *  - 候选差异不明显（价格差 ≤10% 或距离差 ≤20%），需要一句差异说明
 * 时调用；其余路径保持既有模板，避免多一次 LLM 调用与啰嗦。
 */
import type { ChoiceCandidate } from '../ports/index.ts';

const COMPARE_PATTERN =
  /比较|对比|哪个好|哪个更|便宜|贵|近|远|区别|差在哪|compare|cheaper|closer|дешев|ближ|сравн|арзан|жақын|салыстыр/i;

/** 候选之间的价格/距离是否接近到"需要解释差别"。 */
export function candidatesAreClose(candidates: readonly ChoiceCandidate[]): boolean {
  const prices = candidates
    .map((candidate) => candidate.payload.priceFen)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (prices.length >= 2) {
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    if (min > 0 && (max - min) / min <= 0.1) return true;
  }
  const distances = candidates
    .map((candidate) => candidate.payload.distanceMeters)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (distances.length >= 2) {
    const min = Math.min(...distances);
    const max = Math.max(...distances);
    if (min > 0 && (max - min) / min <= 0.2) return true;
  }
  return false;
}

/** 是否值得为本轮候选调用 Composer。 */
export function shouldComposeForCandidates(input: {
  intent: string;
  text: string;
  candidates: readonly ChoiceCandidate[];
}): boolean {
  if (input.candidates.length < 2 || input.candidates.length > 3) return false;
  if (input.intent === 'refine_choices') return true;
  if (COMPARE_PATTERN.test(input.text)) return true;
  return candidatesAreClose(input.candidates);
}

/** 按 conversationId 稳定哈希做 shadow 采样（0..1000，确定性，不用随机数）。 */
export function stableShadowSample(conversationId: string, permille: number): boolean {
  if (permille <= 0) return false;
  if (permille >= 1000) return true;
  let hash = 0;
  for (let index = 0; index < conversationId.length; index += 1) {
    hash = (hash * 31 + conversationId.charCodeAt(index)) >>> 0;
  }
  return hash % 1000 < permille;
}
