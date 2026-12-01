/**
 * 有限策略测试（智能层 v1 §7）：动作白名单、低置信度必须澄清、
 * 对话状态推导与「不重复追问」的澄清选择。
 */
import { describe, expect, it } from 'vitest';
import {
  deriveAct,
  deriveDialogueState,
  detectSlotConflicts,
  pickClarificationSlot,
  validateTurnDecision,
  type TurnDecision,
} from '../src/domain/turn-decision.ts';

// 检索类动作现在要求必填槽位齐全（§7.2），因此基线必须是一份完整决策。
const base: TurnDecision = {
  act: 'search',
  intent: 'find_hotel',
  confidence: 0.9,
  slots: { checkIn: '2026-10-10', checkOut: '2026-10-12' },
};

describe('validateTurnDecision', () => {
  it('允许意图声明过的动作', () => {
    expect(validateTurnDecision(base)).toEqual({ ok: true });
  });

  it('拒绝意图不允许的动作', () => {
    expect(validateTurnDecision({ ...base, act: 'refine', intent: 'request_ride' })).toMatchObject({
      ok: false,
      code: 'act_not_allowed',
    });
  });

  it('低置信度必须走 clarify 或 refuse', () => {
    expect(validateTurnDecision({ ...base, confidence: 0.4 })).toMatchObject({
      ok: false,
      code: 'low_confidence_requires_clarify',
    });
    expect(validateTurnDecision({ ...base, confidence: 0.4, act: 'clarify' })).toEqual({ ok: true });
  });

  it('拒绝模型自带的工具名/执行计划', () => {
    const decision = { ...base, toolName: 'hotel.order.create' } as unknown as TurnDecision;
    expect(validateTurnDecision(decision)).toMatchObject({ ok: false, code: 'tool_name_forbidden' });
  });

  it('拒绝白名单外意图', () => {
    const decision = { ...base, intent: 'transfer_money' } as unknown as TurnDecision;
    expect(validateTurnDecision(decision)).toMatchObject({ ok: false, code: 'intent_not_whitelisted' });
  });
});

describe('decisionCode（§7.1 冻结枚举 + §7.2 硬校验）', () => {
  it('模型未给决策码时按缺失槽位确定性推导', () => {
    expect(validateTurnDecision(base)).toEqual({ ok: true });
    expect(
      validateTurnDecision({
        act: 'clarify',
        intent: 'request_ride',
        confidence: 0.9,
        slots: {},
        missingRequiredSlots: ['origin', 'destination'],
      }),
    ).toEqual({ ok: true });
  });

  it('拒绝枚举外的决策码', () => {
    const decision = { ...base, decisionCode: 'FREE_TEXT_REASON' } as unknown as TurnDecision;
    expect(validateTurnDecision(decision)).toMatchObject({ ok: false, code: 'decision_code_not_allowed' });
  });

  it('拒绝与 act 语义矛盾的决策码', () => {
    const decision = { ...base, act: 'clarify', decisionCode: 'READY_TO_SEARCH' } as unknown as TurnDecision;
    expect(validateTurnDecision(decision)).toMatchObject({ ok: false, code: 'decision_code_act_mismatch' });
  });

  it('clarify 必须有真实缺失、冲突或低置信理由', () => {
    const decision = {
      ...base,
      act: 'clarify',
      confidence: 0.9,
      decisionCode: 'MISSING_REQUIRED_STAY_DATE',
    } as TurnDecision;
    expect(validateTurnDecision(decision)).toMatchObject({ ok: false, code: 'clarify_without_missing_or_conflict' });
  });

  it('检索类动作槽位不全时必须先澄清', () => {
    expect(validateTurnDecision({ ...base, slots: {} })).toMatchObject({
      ok: false,
      code: 'search_slots_incomplete',
    });
  });

  it('handoff 必须满足 Need 最低要求', () => {
    const incomplete = { ...base, act: 'handoff', slots: {}, decisionCode: 'READY_FOR_HANDOFF' } as TurnDecision;
    expect(validateTurnDecision(incomplete)).toMatchObject({ ok: false, code: 'handoff_requires_complete_slots' });
    const ok = { ...base, act: 'handoff', decisionCode: 'READY_FOR_HANDOFF' } as TurnDecision;
    expect(validateTurnDecision(ok)).toEqual({ ok: true });
  });
});

describe('deriveDialogueState', () => {
  it('从历史中收集已追问槽位与确认态', () => {
    const state = deriveDialogueState({
      messages: [
        { role: 'assistant', text: '请提供入住日期', structured: { kind: 'clarify', askedSlot: 'checkIn', missingSlots: ['checkIn', 'checkOut'] } },
        { role: 'user', text: '明天', structured: {} },
        { role: 'assistant', text: '已确认', structured: { kind: 'selection_confirmed' } },
      ],
      slots: { checkIn: '2026-11-07' },
    });
    expect(state.askedSlots).toEqual(['checkIn']);
    expect(state.confirmed).toBe(true);
    expect(state.slotSources.checkIn).toBe('user');
  });
});

describe('pickClarificationSlot', () => {
  it('按必填优先级选第一个未问过的槽位', () => {
    expect(pickClarificationSlot('find_hotel', ['checkOut', 'checkIn'], { askedSlots: [], askedCounts: {}, skippedSlots: [], rejectedProposals: {}, slotSources: {}, confirmed: false })).toBe('checkIn');
  });

  it('不重复问已问过的槽位', () => {
    expect(
      pickClarificationSlot('find_hotel', ['checkIn', 'checkOut'], { askedSlots: ['checkIn'], askedCounts: { checkIn: 1 }, skippedSlots: [], rejectedProposals: {}, slotSources: {}, confirmed: false }),
    ).toBe('checkOut');
  });

  it('全部问过仍缺失时返回 null（交由 recover）', () => {
    expect(
      pickClarificationSlot('find_hotel', ['checkIn'], { askedSlots: ['checkIn'], askedCounts: { checkIn: 1 }, skippedSlots: [], rejectedProposals: {}, slotSources: {}, confirmed: false }),
    ).toBeNull();
  });
});

describe('deriveAct', () => {
  it('缺槽位 → clarify；有候选 → search；非业务 → refuse', () => {
    expect(deriveAct('find_hotel', { hasChoices: false, missing: ['checkIn'] })).toBe('clarify');
    expect(deriveAct('find_hotel', { hasChoices: true, missing: [] })).toBe('search');
    expect(deriveAct('social', { hasChoices: false, missing: [] })).toBe('refuse');
    expect(deriveAct('refine_choices', { hasChoices: true, missing: [] })).toBe('refine');
  });
});
describe('建议值（proposedSlots）白名单', () => {
  it('必须是该意图已知槽位', () => {
    expect(
      validateTurnDecision({
        ...base,
        act: 'clarify',
        proposedSlots: { unknownSlot: { value: 1, requiresConfirmation: true, source: 'model_suggestion' } },
      }),
    ).toMatchObject({ ok: false, code: 'proposed_slot_not_allowed' });
  });

  it('必须显式要求确认，不能静默写入', () => {
    expect(
      validateTurnDecision({
        ...base,
        act: 'clarify',
        proposedSlots: {
          checkIn: { value: '2026-11-07', requiresConfirmation: false as never, source: 'model_suggestion' },
        },
      }),
    ).toMatchObject({ ok: false, code: 'proposal_requires_confirmation' });
  });

  it('合法建议值通过校验', () => {
    expect(
      validateTurnDecision({
        ...base,
        act: 'clarify',
        slots: { checkOut: '2026-10-12' },
        proposedSlots: { checkIn: { value: '2026-11-07', requiresConfirmation: true, source: 'model_suggestion' } },
      }),
    ).toEqual({ ok: true });
  });
});

describe('detectSlotConflicts（§7.2 隐式改值）', () => {
  it('明确的纠正措辞不算冲突', () => {
    expect(
      detectSlotConflicts({
        previous: { checkIn: '2026-11-07' },
        incoming: { checkIn: '2026-11-08' },
        text: '不对，改成 11 月 8 日入住',
      }),
    ).toEqual([]);
  });

  it('没有纠正词的改值算冲突', () => {
    expect(
      detectSlotConflicts({
        previous: { checkIn: '2026-11-07' },
        incoming: { checkIn: '2026-11-08' },
        text: '11 月 8 日入住',
      }),
    ).toEqual(['checkIn']);
  });

  it('同值不算冲突，非监听槽位不算冲突', () => {
    expect(
      detectSlotConflicts({
        previous: { checkIn: '2026-11-07', specialRequests: 'a' },
        incoming: { checkIn: '2026-11-07', specialRequests: 'b' },
        text: '就这个',
      }),
    ).toEqual([]);
  });
});
