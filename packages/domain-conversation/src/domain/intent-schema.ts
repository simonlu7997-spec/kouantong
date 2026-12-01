/**
 * @ktt/domain-conversation / domain / intent-schema —— 模型输出的严格 JSON Schema 校验（§3 / §4.4）。
 *
 * 规则：
 *  - 结构严格（strict）：出现未知字段即判非法，避免模型夹带自由文本事实；
 *  - 意图必须落在白名单内；
 *  - confidence 必须 0..1；slots 值只允许标量或 null；
 *  - 校验失败返回可判定的失败原因，由编排层走降级链路（模型不可用/输出非法 → 关键词规则），
 *    绝不把非法输出当作意图结果使用。
 */
import { z } from 'zod';
import {
  INTENT_WHITELIST,
  isWhitelistedIntent,
  type Intent,
  type IntentResult,
  type RefinementInstruction,
  type SlotProposal,
  type SlotProposalBasis,
} from './intents.ts';
import { knownSlots, normalizeModelSlots } from './slots.ts';
import { DECISION_CODES, TURN_ACTS, type DecisionCode, type TurnAct } from './turn-decision.ts';
import { emptyPhrases, parsePhraseCandidates, type PhraseCandidates } from './phrases.ts';
import type { AppLocale } from '../ports/index.ts';

export const scalarSlotSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/**
 * Task 33（§4.4 refinement 契约）：模型只能给「方向 + 要排除的候选 id」，
 * 价格/距离的排序与裁剪由领域确定性完成。结构严格，非法即整条意图结果作废（走降级）。
 */
export const refinementInstructionSchema = z
  .object({
    operation: z.enum(['filter', 'rerank', 'exclude_shown']),
    priceDirection: z.enum(['lower']).nullable(),
    distanceDirection: z.enum(['nearer']).nullable(),
    excludeChoiceIds: z.array(z.string().min(1)).max(64),
  })
  .strict();

/**
 * 顶层结构严格：未知字段、意图白名单、confidence 范围、safety 枚举、missingRequiredSlots 形状
 * 仍必须精确匹配。仅 slots 的「值」放宽为 unknown，由 normalizeModelSlots 做容错规范化
 * —— 真实模型偶发给出标量数组 / 别名槽位名时，不应让整条意图结果作废（降级）。
 */
/** Task 33：refine_choices 的受控结构（严格；缺省即无重筛指令）。 */
export const refinementSchema = z
  .object({
    operation: z.enum(['filter', 'rerank', 'exclude_shown']),
    priceDirection: z.enum(['lower']).nullable(),
    distanceDirection: z.enum(['nearer']).nullable(),
    excludeChoiceIds: z.array(z.string().min(1)).max(20),
  })
  .strict();

export const intentResultSchema = z
  .object({
    intent: z.enum(INTENT_WHITELIST),
    confidence: z.number().min(0).max(1),
    slots: z.record(z.string(), z.unknown()),
    missingRequiredSlots: z.array(z.string().min(1)),
    // 实测：模型经常省略 safety（180 条真实评估里约 1/3），
    // 但缺失 ≠ 非法输出 —— 缺省按 'ok' 处理，非法枚举值仍然整条拒绝。
    safety: z.enum(['ok', 'unsupported', 'sensitive']).optional(),
    /**
     * 同一轮联合输出的可选话术候选（§3.2 / Task 26）：
     * 结构在 parsePhraseCandidates 中逐条严格校验；此处只做「可选、未知结构」占位，
     * 使非法候选只被丢弃、不会让整条意图结果作废（话术失败不得阻断核心旅程）。
     */
    phrases: z.unknown().optional(),
    /** Task 33：仅 refine_choices 使用；其他意图可缺省。 */
    refinement: refinementSchema.optional(),
  })
  .strict();

export type RawIntentResult = z.infer<typeof intentResultSchema>;

export type ParseFailureReason = 'not_object' | 'schema_invalid' | 'intent_not_whitelisted';

export type ParseOutcome =
  | { ok: true; value: IntentResult; phrases: PhraseCandidates }
  | { ok: false; reason: ParseFailureReason; issues: string[] };

export interface ParseIntentOptions {
  /**
   * 会话 locale：提供时对同一轮返回的 phrases 做严格校验（语言脚本 / 确定性事实 / 占位符）。
   * 未提供（如 §7.8 LLMPort 只需意图/槽位）时话术候选视为未提供，不影响意图结果。
   */
  locale?: AppLocale;
}

/** 校验模型输出；任何非法路径都返回 ok:false（调用方据此降级）。 */
const PROPOSAL_BASES: readonly SlotProposalBasis[] = ['product_default', 'current_time', 'explicit_memory'];
const MAX_PROPOSALS = 5;

/**
 * §7.4：逐条校验建议值。非法项直接丢弃（不让整条分类结果作废），
 * 只允许该意图已知槽位、标量值、白名单 basis，且必须显式确认。
 */
export function parseSlotProposals(raw: unknown, intent: Intent): SlotProposal[] {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set(knownSlots(intent));
  const out: SlotProposal[] = [];
  for (const item of raw.slice(0, MAX_PROPOSALS)) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.slot !== 'string' || !allowed.has(record.slot)) continue;
    const value = record.value;
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
    if (typeof record.basis !== 'string' || !(PROPOSAL_BASES as readonly string[]).includes(record.basis)) continue;
    if (record.requiresConfirmation !== true) continue;
    if (out.some((proposal) => proposal.slot === record.slot)) continue;
    out.push({ slot: record.slot, value, basis: record.basis as SlotProposalBasis, requiresConfirmation: true });
  }
  return out;
}

export function parseIntentResult(raw: unknown, options: ParseIntentOptions = {}): ParseOutcome {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'not_object', issues: ['模型输出不是 JSON 对象'] };
  }
  const objective = raw as Record<string, unknown>;
  if (!isWhitelistedIntent(objective.intent)) {
    return {
      ok: false,
      reason: 'intent_not_whitelisted',
      issues: ['意图不在白名单内：' + String(objective.intent)],
    };
  }
  // 智能层 v1 §7：act 先摘出来单独校验 —— 非法 act 只丢弃该字段，
  // 不能让整条意图结果因 .strict() 校验失败而作废（otherwise 会把一次可用的分类降级）。
  const rawAct = (raw as Record<string, unknown>).act;
  const rawProposals = (raw as Record<string, unknown>).proposals;
  const rawDecisionCode = (raw as Record<string, unknown>).decisionCode;
  const withoutAct = { ...(raw as Record<string, unknown>) };
  delete withoutAct.act;
  // proposals 同样单独校验：非法项丢弃即可，不能让整条分类结果作废。
  delete withoutAct.proposals;
  // decisionCode 同理：非法值丢弃后按 act 推导，不整条作废。
  delete withoutAct.decisionCode;
  const act =
    typeof rawAct === 'string' && (TURN_ACTS as readonly string[]).includes(rawAct) ? (rawAct as TurnAct) : undefined;
  const decisionCode =
    typeof rawDecisionCode === 'string' && (DECISION_CODES as readonly string[]).includes(rawDecisionCode)
      ? (rawDecisionCode as DecisionCode)
      : undefined;
  const parsed = intentResultSchema.safeParse(withoutAct);
  if (!parsed.success) {
    return {
      ok: false,
      reason: 'schema_invalid',
      issues: parsed.error.issues.map((issue) => issue.path.join('.') + ': ' + issue.message),
    };
  }
  const value: IntentResult = {
    intent: parsed.data.intent,
    confidence: parsed.data.confidence,
    slots: normalizeModelSlots(parsed.data.intent, parsed.data.slots),
    missingRequiredSlots: parsed.data.missingRequiredSlots,
    safety: parsed.data.safety ?? 'ok',
    refinement: (parsed.data.refinement as RefinementInstruction | undefined) ?? null,
    ...(act ? { act } : {}),
    ...(decisionCode ? { decisionCode } : {}),
    ...(() => {
      const proposals = parseSlotProposals(rawProposals, parsed.data.intent);
      return proposals.length > 0 ? { proposals } : {};
    })(),
  };
  // 话术候选逐条校验：非法候选被丢弃，但绝不影响上面的意图/槽位结果。
  const phrases = options.locale
    ? parsePhraseCandidates(parsed.data.phrases, options.locale)
    : emptyPhrases();
  return { ok: true, value, phrases };
}
