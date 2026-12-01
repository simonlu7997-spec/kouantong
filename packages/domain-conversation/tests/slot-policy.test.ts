/**
 * §7.4 / §7.5：澄清选择算法（一次一个、按风险排序、不重复追问、不死循环）
 * 与建议值确认/拒绝的判定测试。
 */
import { describe, expect, it } from 'vitest';
import {
  isAffirmative,
  isNegative,
  isSkipUtterance,
  selectNextClarification,
} from '../src/domain/slot-policy.ts';
import { deriveDialogueState, resolvePendingProposal } from '../src/domain/turn-decision.ts';

const emptyState = {
  askedSlots: [],
  askedCounts: {},
  skippedSlots: [],
  rejectedProposals: {},
  slotSources: {},
  confirmed: false,
};

describe('selectNextClarification', () => {
  it('必填按风险优先级：先问入住日期再问退房日期', () => {
    expect(selectNextClarification('find_hotel', ['checkOut', 'checkIn'], emptyState)).toEqual({
      kind: 'ask',
      slot: 'checkIn',
    });
  });

  it('高代价槽位问过一次仍缺失 → 交页面 handoff，不重复追问', () => {
    const outcome = selectNextClarification('find_hotel', ['checkIn'], {
      ...emptyState,
      askedSlots: ['checkIn'],
      askedCounts: { checkIn: 1 },
    });
    expect(outcome).toMatchObject({ kind: 'handoff', reason: 'asked_and_unanswered' });
  });

  it('用户说过「不知道」的必填槽位 → 直接 handoff', () => {
    const outcome = selectNextClarification('request_ride', ['origin', 'destination'], {
      ...emptyState,
      askedSlots: ['origin'],
      askedCounts: { origin: 1 },
      skippedSlots: ['origin'],
    });
    expect(outcome).toMatchObject({ kind: 'handoff', reason: 'declined_by_user' });
  });

  it('低风险槽位问过一次后先问别的', () => {
    const outcome = selectNextClarification('book_hotel', ['checkIn', 'guestCount'], {
      ...emptyState,
      askedSlots: ['guestCount'],
      askedCounts: { guestCount: 1 },
    });
    expect(outcome).toEqual({ kind: 'ask', slot: 'checkIn' });
  });

  it('全部问过且都不是高代价槽位 → exhausted handoff', () => {
    const outcome = selectNextClarification('book_hotel', ['guestCount'], {
      ...emptyState,
      askedSlots: ['guestCount'],
      askedCounts: { guestCount: 1 },
    });
    expect(outcome).toMatchObject({ kind: 'handoff', reason: 'exhausted' });
  });
});

describe('放弃/确认/拒绝的表达识别（三语）', () => {
  it('识别「不知道 / 随便」', () => {
    expect(isSkipUtterance('不知道')).toBe(true);
    expect(isSkipUtterance('随便吧')).toBe(true);
    expect(isSkipUtterance('не знаю')).toBe(true);
    expect(isSkipUtterance('білмеймін')).toBe(true);
  });

  it('正常陈述不误判为放弃', () => {
    expect(isSkipUtterance('我明天下午三点到霍尔果斯')).toBe(false);
    expect(isSkipUtterance('随便看看有什么宾馆')).toBe(false);
  });

  it('识别肯定与否定', () => {
    expect(isAffirmative('好')).toBe(true);
    expect(isAffirmative('是的')).toBe(true);
    expect(isAffirmative('ok')).toBe(true);
    expect(isNegative('不用')).toBe(true);
    expect(isNegative('换一个')).toBe(true);
    expect(isNegative('no')).toBe(true);
    expect(isNegative('可以')).toBe(false);
  });
});

describe('deriveDialogueState：追问计数与跳过', () => {
  it('统计每个槽位被问了几次', () => {
    const state = deriveDialogueState({
      messages: [
        { role: 'assistant', text: '入住日期？', structured: { kind: 'clarify', askedSlot: 'checkIn' } },
        { role: 'user', text: '不知道' },
        { role: 'assistant', text: '退房日期？', structured: { kind: 'clarify', askedSlot: 'checkOut' } },
      ],
      slots: {},
    });
    expect(state.askedCounts).toEqual({ checkIn: 1, checkOut: 1 });
    expect(state.skippedSlots).toEqual(['checkIn']);
  });

  it('拒绝建议值后记录 rejectedProposals', () => {
    const state = deriveDialogueState({
      messages: [
        { role: 'assistant', text: '按一间房可以吗？', structured: { askedSlot: 'roomCount', proposalValue: 1 } },
        { role: 'user', text: '不用' },
      ],
      slots: {},
    });
    expect(state.rejectedProposals).toEqual({ roomCount: 1 });
  });
});

describe('resolvePendingProposal', () => {
  it('明确同意才算接受', () => {
    expect(
      resolvePendingProposal([
        { role: 'assistant', text: '按一间房可以吗？', structured: { askedSlot: 'roomCount', proposalValue: 1 } },
        { role: 'user', text: '好' },
      ]),
    ).toMatchObject({ slot: 'roomCount', value: 1, accepted: true });
  });

  it('含糊回复不算接受', () => {
    expect(
      resolvePendingProposal([
        { role: 'assistant', text: '按一间房可以吗？', structured: { askedSlot: 'roomCount', proposalValue: 1 } },
        { role: 'user', text: '两个人住' },
      ]),
    ).toBeNull();
  });
});
