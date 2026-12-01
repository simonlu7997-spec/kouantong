import { describe, expect, it } from 'vitest';

import {
  MAX_BUSINESS_FEN,
  MAX_SAFE_FEN,
  businessFenSchema,
  fenSchema,
} from '../src/common/index.ts';

/**
 * P2-3：金额 schema 必须拒绝超出 JavaScript 安全整数的值，避免 bigint→Number
 * 映射时发生精度丢失，导致错误分账或数据库溢出。
 */
describe('fenSchema 安全整数边界（P2-3）', () => {
  it('接受 0 与常规金额', () => {
    expect(fenSchema.safeParse(0).success).toBe(true);
    expect(fenSchema.safeParse(1999).success).toBe(true);
    expect(fenSchema.safeParse(MAX_SAFE_FEN).success).toBe(true);
  });

  it('拒绝负数与浮点', () => {
    expect(fenSchema.safeParse(-1).success).toBe(false);
    expect(fenSchema.safeParse(1.5).success).toBe(false);
  });

  it('拒绝超过 2^53-1 的值（精度已丢失）', () => {
    expect(fenSchema.safeParse(MAX_SAFE_FEN + 1).success).toBe(false);
    expect(fenSchema.safeParse(Number.MAX_SAFE_INTEGER * 4).success).toBe(false);
    expect(fenSchema.safeParse(Infinity).success).toBe(false);
    expect(fenSchema.safeParse(Number.NaN).success).toBe(false);
  });

  it('businessFenSchema 进一步收紧到业务上限', () => {
    expect(businessFenSchema.safeParse(MAX_BUSINESS_FEN).success).toBe(true);
    expect(businessFenSchema.safeParse(MAX_BUSINESS_FEN + 1).success).toBe(false);
    expect(businessFenSchema.safeParse(MAX_SAFE_FEN).success).toBe(false);
  });
});
