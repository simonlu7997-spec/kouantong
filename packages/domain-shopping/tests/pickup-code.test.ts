import { describe, expect, it } from 'vitest';
import { generatePickupCode, PICKUP_CODE_LENGTH } from '../src/domain/pickup-code.ts';

describe('generatePickupCode', () => {
  it('生成 8 位纯数字提货码', () => {
    for (let i = 0; i < 50; i += 1) {
      const code = generatePickupCode();
      expect(code).toHaveLength(PICKUP_CODE_LENGTH);
      expect(code).toMatch(/^\d{8}$/);
    }
  });

  it('连续生成基本不重复', () => {
    const codes = new Set(Array.from({ length: 100 }, () => generatePickupCode()));
    expect(codes.size).toBeGreaterThan(95);
  });
});
