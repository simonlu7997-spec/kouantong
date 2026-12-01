/**
 * Composer 调用策略测试：不是所有候选都值得生成一段话。
 */
import { describe, expect, it } from 'vitest';
import { candidatesAreClose, shouldComposeForCandidates, stableShadowSample } from '../src/domain/composer-policy.ts';
import type { ChoiceCandidate } from '../src/ports/index.ts';

function candidate(id: string, payload: Record<string, unknown>): ChoiceCandidate {
  return { id, kind: 'hotel', title: 'c' + id, subtitle: '', score: 1, payload };
}

describe('shouldComposeForCandidates', () => {
  it('用户明确要求比较时调用', () => {
    expect(
      shouldComposeForCandidates({ intent: 'find_hotel', text: '哪个更便宜', candidates: [candidate('1', { priceFen: 10000 }), candidate('2', { priceFen: 30000 })] }),
    ).toBe(true);
    expect(shouldComposeForCandidates({ intent: 'refine_choices', text: '换一家', candidates: [candidate('1', {}), candidate('2', {})] })).toBe(true);
  });

  it('候选差异明显且用户没问比较时不调用', () => {
    expect(
      shouldComposeForCandidates({ intent: 'find_hotel', text: '找宾馆', candidates: [candidate('1', { priceFen: 10000 }), candidate('2', { priceFen: 50000 })] }),
    ).toBe(false);
  });

  it('价格接近（≤10%）时调用以解释差异', () => {
    expect(candidatesAreClose([candidate('1', { priceFen: 20000 }), candidate('2', { priceFen: 21000 })])).toBe(true);
    expect(
      shouldComposeForCandidates({ intent: 'find_hotel', text: '找宾馆', candidates: [candidate('1', { priceFen: 20000 }), candidate('2', { priceFen: 21000 })] }),
    ).toBe(true);
  });

  it('只有一个候选时不调用', () => {
    expect(shouldComposeForCandidates({ intent: 'find_hotel', text: '哪个好', candidates: [candidate('1', {})] })).toBe(false);
  });

  it('超过三个候选时不调用', () => {
    const many = [candidate('1', {}), candidate('2', {}), candidate('3', {}), candidate('4', {})];
    expect(shouldComposeForCandidates({ intent: 'find_hotel', text: '哪个好', candidates: many })).toBe(false);
  });
});

describe('stableShadowSample', () => {
  it('同一会话结果稳定，且 0/1000 为边界', () => {
    expect(stableShadowSample('conv-1', 0)).toBe(false);
    expect(stableShadowSample('conv-1', 1000)).toBe(true);
    expect(stableShadowSample('conv-1', 500)).toBe(stableShadowSample('conv-1', 500));
  });
});
