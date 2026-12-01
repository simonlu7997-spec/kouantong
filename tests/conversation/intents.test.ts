/**
 * tests/conversation/intents —— Task 18：意图 Schema、槽位规则、3 选 1 与工具白名单（ARCH_SPEC §4.4 / §10.4 / §8）。
 */
import { describe, expect, it } from 'vitest';
import {
  INTENT_WHITELIST,
  ConversationToolRegistry,
  ToolWhitelistError,
  detectSensitive,
  deterministicRank,
  isWhitelistedIntent,
  mergeSlots,
  missingRequiredSlots,
  normalizeSlots,
  parseIntentResult,
  presentChoices,
  ruleClassify,
  type ChoiceCandidate,
  type Intent,
} from '../../packages/domain-conversation/src/index.ts';

function candidate(id: string, score: number, priceBand?: string): ChoiceCandidate {
  return {
    id,
    kind: 'hotel',
    title: 'T-' + id,
    subtitle: 'S-' + id,
    score,
    payload: priceBand ? { priceBand } : {},
  };
}

describe('intent whitelist', () => {
  it('exposes the seventeen intents from §4.4（含 v1.0.20 出行三意图）', () => {
    expect(INTENT_WHITELIST).toHaveLength(17);
    expect(INTENT_WHITELIST).toEqual(
      expect.arrayContaining([
        'social',
        'capability_help',
        'unsupported_topic',
        'refine_choices',
        'request_ride',
        'cancel_ride',
        'ride_status',
      ]),
    );
    expect(isWhitelistedIntent('find_hotel')).toBe(true);
    expect(isWhitelistedIntent('delete_everything')).toBe(false);
  });
});

describe('strict JSON Schema validation of model output', () => {
  it('accepts a well-formed result', () => {
    const outcome = parseIntentResult({
      intent: 'find_hotel',
      confidence: 0.93,
      slots: { checkIn: '2026-10-10' },
      missingRequiredSlots: ['checkOut'],
      safety: 'ok',
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.intent).toBe('find_hotel');
      expect(outcome.value.slots.checkIn).toBe('2026-10-10');
    }
  });

  it('rejects unknown extra fields (model must not smuggle facts)', () => {
    const outcome = parseIntentResult({
      intent: 'find_hotel',
      confidence: 0.9,
      slots: {},
      missingRequiredSlots: [],
      safety: 'ok',
      priceFen: 999,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('schema_invalid');
  });

  it('rejects non-whitelisted intents and non-objects', () => {
    const notWhitelisted = parseIntentResult({ intent: 'hack_admin', confidence: 0.9, slots: {}, missingRequiredSlots: [], safety: 'ok' });
    expect(notWhitelisted.ok).toBe(false);
    if (!notWhitelisted.ok) expect(notWhitelisted.reason).toBe('intent_not_whitelisted');
    const notObject = parseIntentResult('boom');
    expect(notObject.ok).toBe(false);
    if (!notObject.ok) expect(notObject.reason).toBe('not_object');
  });

  it('rejects out-of-range confidence', () => {
    const outcome = parseIntentResult({ intent: 'human_help', confidence: 1.5, slots: {}, missingRequiredSlots: [], safety: 'ok' });
    expect(outcome.ok).toBe(false);
  });
});

describe('slot rules', () => {
  it('lists required slots in clarification priority order', () => {
    expect(missingRequiredSlots('find_hotel', {})).toEqual(['checkIn', 'checkOut']);
    expect(missingRequiredSlots('find_hotel', { checkIn: '2026-10-10' })).toEqual(['checkOut']);
    expect(missingRequiredSlots('book_hotel', { checkIn: '2026-10-10', checkOut: '2026-10-11' })).toEqual(['roomCount']);
    expect(missingRequiredSlots('find_food', {})).toEqual([]);
  });

  it('drops unknown slots and merges across turns without losing prior values', () => {
    // 早于今天的住宿日期会被确定性丢弃：用相对日期，避免测试随时间腐化。
    const day = (offset: number): string => {
      const date = new Date();
      date.setDate(date.getDate() + offset);
      return date.toISOString().slice(0, 10);
    };
    const checkIn = day(1);
    const checkOut = day(3);
    const normalized = normalizeSlots('find_hotel', { checkIn, evil: 'x' } as never);
    expect(Object.keys(normalized)).toEqual(['checkIn']);
    const merged = mergeSlots('find_hotel', { checkIn }, { checkOut });
    expect(merged).toEqual({ checkIn, checkOut });
  });
});

describe('keyword fallback (model unavailable / invalid output)', () => {
  it('classifies zh / ru / kk samples deterministically', () => {
    expect(ruleClassify({ text: '帮我找个宾馆', locale: 'zh-CN' }).intent).toBe('find_hotel');
    expect(ruleClassify({ text: 'хочу поесть в ресторане', locale: 'ru-RU' }).intent).toBe('find_food');
    expect(ruleClassify({ text: 'массаж керек', locale: 'kk-KZ' }).intent).toBe('find_leisure');
    expect(ruleClassify({ text: '我的订单到哪了', locale: 'zh-CN' }).intent).toBe('track_order');
  });

  it('returns no intent (confidence 0) when nothing matches → caller shows shortcuts', () => {
    const result = ruleClassify({ text: 'asdf qwerty', locale: 'zh-CN' });
    expect(result.intent).toBeNull();
    expect(result.confidence).toBe(0);
  });

  it('flags sensitive keywords so they are never forwarded to the model', () => {
    expect(detectSensitive('我的身份证号是 123')).toBe('sensitive');
    const result = ruleClassify({ text: '银行卡号帮我翻译', locale: 'zh-CN' });
    expect(result.safety).toBe('sensitive');
    expect(result.intent).toBeNull();
  });
});

describe('3 选 1 presentation', () => {
  it('returns exactly three when supply is sufficient', () => {
    const ranked = deterministicRank([candidate('b', 10), candidate('a', 10), candidate('c', 5), candidate('d', 1)], null);
    expect(ranked.map((entry) => entry.id).slice(0, 3)).toEqual(['a', 'b', 'c']);
    const presented = presentChoices(ranked);
    expect(presented.choices).toHaveLength(3);
    expect(presented.choiceReason).toBe('normal');
  });

  it('never pads to three when supply is short, and reports no_result for zero', () => {
    expect(presentChoices([candidate('a', 1), candidate('b', 2)])).toMatchObject({
      choiceReason: 'insufficient_supply',
    });
    expect(presentChoices([])).toEqual({ choices: [], choiceReason: 'no_result' });
  });

  it('boosts the visitor preferred price band deterministically', () => {
    const ranked = deterministicRank([candidate('a', 10, 'premium'), candidate('b', 9, 'budget')], {
      priceBand: 'budget',
    });
    expect(ranked[0]?.id).toBe('b');
  });
});

describe('tool whitelist', () => {
  function buildRegistry(trace: string[]): ConversationToolRegistry {
    const registry = new ConversationToolRegistry();
    registry.register({
      name: 'hotel.search',
      kind: 'read',
      intents: ['find_hotel'],
      handler: async () => {
        trace.push('hotel.search');
        return [candidate('h1', 3), candidate('h2', 2), candidate('h3', 1)];
      },
    });
    return registry;
  }

  it('rejects unregistered tool names (AI cannot name arbitrary tools)', async () => {
    const registry = buildRegistry([]);
    await expect(
      registry.executeByName('admin.deleteMerchant', {
        intent: 'find_hotel',
        slots: {},
        conversationId: 'c1',
        visitorId: 'v1',
      }),
    ).rejects.toBeInstanceOf(ToolWhitelistError);
  });

  it('rejects write tools on the read-only path', async () => {
    const registry = buildRegistry([]);
    await expect(
      registry.executeByName('hotel.order.create', {
        intent: 'book_hotel',
        slots: {},
        conversationId: 'c1',
        visitorId: 'v1',
      }),
    ).rejects.toMatchObject({ code: 'KTT_1002' });
  });

  it('rejects a read tool used for a different intent', async () => {
    const registry = buildRegistry([]);
    await expect(
      registry.executeByName('hotel.search', {
        intent: 'find_food',
        slots: {},
        conversationId: 'c1',
        visitorId: 'v1',
      }),
    ).rejects.toMatchObject({ code: 'KTT_1002' });
  });

  it('rejects intents outside the whitelist outright', () => {
    const registry = buildRegistry([]);
    expect(() => registry.assertIntentAllowed('transfer_money' as Intent)).toThrow(ToolWhitelistError);
  });

  it('executeWrite 在任何状态下都拒绝：对话层没有写工具（Phase 0 边界修复）', async () => {
    const trace: string[] = [];
    const registry = buildRegistry(trace);
    await expect(
      registry.executeWrite({
        conversationState: 'classifying',
        selectedChoiceId: null,
        tool: { intent: 'book_hotel', slots: {}, conversationId: 'c1', visitorId: 'v1' },
      }),
    ).rejects.toMatchObject({ code: 'KTT_1002' });
    // 即使满足 awaiting_choice + 明确选择，也没有白名单写工具可执行。
    await expect(
      registry.executeWrite({
        conversationState: 'awaiting_choice',
        selectedChoiceId: 'order-1',
        tool: { intent: 'book_hotel', slots: {}, conversationId: 'c1', visitorId: 'v1' },
      }),
    ).rejects.toMatchObject({ code: 'KTT_1002' });
    expect(trace).toEqual([]);
  });

  it('注册表不提供任何写工具（任意意图）', () => {
    const registry = buildRegistry([]);
    for (const intent of ['book_hotel', 'search_product', 'request_ride', 'find_hotel'] as Intent[]) {
      expect(registry.writeToolsFor(intent)).toHaveLength(0);
    }
  });
});

describe('parser tolerance for real-model slot shapes (regression)', () => {
  /** 真实 DeepSeek（temperature=0, json_object）对代搜句子的原始输出。 */
  const realModelOutput = {
    intent: 'search_product',
    confidence: 0.95,
    slots: {
      product: 'iPhone 15 手机壳',
      attributes: ['透明', '防摔'],
      budget: '100元以内',
      quantity: 2,
    },
    missingRequiredSlots: [],
    safety: 'ok',
  };

  it('no longer degrades; array attributes + invented slot names map to canonical slots', () => {
    const outcome = parseIntentResult(realModelOutput);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.intent).toBe('search_product');
    expect(outcome.value.slots.query).toBe('iPhone 15 手机壳');
    expect(outcome.value.slots.specifications).toBe('透明、防摔');
    expect(outcome.value.slots.quantity).toBe(2);
    // 「100元以内」不是「分」整数 → 数值槽位无法规范化 → 安全丢弃（不整体降级）。
    expect(outcome.value.slots.budgetMaxFen).toBeUndefined();
  });

  it('joins canonical array slots with the agreed separator', () => {
    const outcome = parseIntentResult({
      intent: 'search_product',
      confidence: 0.9,
      slots: { query: '手机壳', specifications: ['透明', '防摔', '磨砂'] },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value.slots.specifications).toBe('透明、防摔、磨砂');
  });

  it('coerces numeric slots from arrays / numeric strings, and drops non-numeric values', () => {
    const outcome = parseIntentResult({
      intent: 'search_product',
      confidence: 0.9,
      slots: { query: '手机壳', quantity: ['2'], budgetMaxFen: '10000' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.slots.quantity).toBe(2);
      expect(outcome.value.slots.budgetMaxFen).toBe(10000);
    }
  });

  it('drops an un-normalisable required slot instead of degrading → clarification path', () => {
    const outcome = parseIntentResult({
      intent: 'search_product',
      confidence: 0.9,
      slots: { product: { nested: true } },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(missingRequiredSlots('search_product', outcome.value.slots)).toEqual(['query']);
  });

  it('still degrades on whitelist / confidence / safety violations', () => {
    const notWhitelisted = parseIntentResult({ ...realModelOutput, intent: 'transfer_money' });
    expect(notWhitelisted.ok).toBe(false);
    if (!notWhitelisted.ok) expect(notWhitelisted.reason).toBe('intent_not_whitelisted');

    const badConfidence = parseIntentResult({ ...realModelOutput, confidence: 1.2 });
    expect(badConfidence.ok).toBe(false);
    if (!badConfidence.ok) expect(badConfidence.reason).toBe('schema_invalid');

    const badSafety = parseIntentResult({ ...realModelOutput, safety: 'whatever' });
    expect(badSafety.ok).toBe(false);
    if (!badSafety.ok) expect(badSafety.reason).toBe('schema_invalid');

    const unknownTopLevel = parseIntentResult({ ...realModelOutput, priceFen: 999 });
    expect(unknownTopLevel.ok).toBe(false);
    if (!unknownTopLevel.ok) expect(unknownTopLevel.reason).toBe('schema_invalid');
  });
});
