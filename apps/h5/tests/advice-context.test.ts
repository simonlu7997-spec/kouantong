import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ADVICE_CONTEXT,
  budgetFit,
  sanitizeAdviceContext,
} from '../src/lib/advice-context.ts';

describe('sanitizeAdviceContext', () => {
  it('缺省/脏数据回落到默认值', () => {
    expect(sanitizeAdviceContext(null)).toEqual(DEFAULT_ADVICE_CONTEXT);
    expect(sanitizeAdviceContext({ partySize: 'abc', budgetFen: 'x' })).toEqual(DEFAULT_ADVICE_CONTEXT);
  });

  it('人数收敛到 1–20 的整数', () => {
    expect(sanitizeAdviceContext({ partySize: 0 }).partySize).toBe(1);
    expect(sanitizeAdviceContext({ partySize: 99 }).partySize).toBe(20);
    expect(sanitizeAdviceContext({ partySize: 3.6 }).partySize).toBe(4);
  });

  it('预算非正数视为不限，上限收敛', () => {
    expect(sanitizeAdviceContext({ budgetFen: 0 }).budgetFen).toBeNull();
    expect(sanitizeAdviceContext({ budgetFen: -100 }).budgetFen).toBeNull();
    expect(sanitizeAdviceContext({ budgetFen: 99_999_999 }).budgetFen).toBe(10_000_000);
  });

  it('偏好只认 true', () => {
    expect(sanitizeAdviceContext({ needsParking: 'yes', needsVisaInfo: 1 })).toMatchObject({
      needsParking: false,
      needsVisaInfo: false,
    });
    expect(sanitizeAdviceContext({ needsParking: true, needsVisaInfo: true })).toMatchObject({
      needsParking: true,
      needsVisaInfo: true,
    });
  });
});

describe('budgetFit', () => {
  it('未设预算 → unknown', () => {
    expect(budgetFit(12000, null)).toBe('unknown');
  });

  it('预算内 / 超预算', () => {
    expect(budgetFit(10000, 10000)).toBe('within');
    expect(budgetFit(10001, 10000)).toBe('over');
  });
});
