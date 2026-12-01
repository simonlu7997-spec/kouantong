/**
 * 模型输出 act 字段的解析测试（智能层 v1 §7.6）。
 * 合法 act 被保留；非法 act 只丢字段，不得让整条分类结果作废。
 */
import { describe, expect, it } from 'vitest';
import { parseIntentResult } from '../src/domain/intent-schema.ts';

const base = {
  intent: 'find_hotel',
  confidence: 0.9,
  slots: {},
  missingRequiredSlots: [],
  safety: 'ok',
};

describe('act parsing', () => {
  it('合法 act 被保留', () => {
    const outcome = parseIntentResult({ ...base, act: 'compare' });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value.act).toBe('compare');
  });

  it('非法 act 被丢弃，但意图/槽位解析仍然成功', () => {
    const outcome = parseIntentResult({ ...base, act: 'delete_everything' });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.act).toBeUndefined();
      expect(outcome.value.intent).toBe('find_hotel');
    }
  });

  it('缺省 act 时解析成功且无该字段', () => {
    const outcome = parseIntentResult(base);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value.act).toBeUndefined();
  });
});
describe('safety 字段容错', () => {
  const base = { intent: 'find_food', confidence: 0.9, slots: {}, missingRequiredSlots: [] };

  it('模型省略 safety 时按 ok 处理，不整条作废', () => {
    const outcome = parseIntentResult(base);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value.safety).toBe('ok');
  });

  it('非法 safety 值仍然整条拒绝', () => {
    const outcome = parseIntentResult({ ...base, safety: 'probably_fine' });
    expect(outcome.ok).toBe(false);
  });
});
describe('decisionCode 模型输出解析', () => {
  const base = { intent: 'find_hotel', confidence: 0.9, slots: {}, missingRequiredSlots: [] };

  it('合法决策码被保留', () => {
    const outcome = parseIntentResult({ ...base, decisionCode: 'MISSING_REQUIRED_STAY_DATE' });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.value.decisionCode).toBe('MISSING_REQUIRED_STAY_DATE');
  });

  it('非法决策码被丢弃，但意图仍可用', () => {
    const outcome = parseIntentResult({ ...base, decisionCode: '因为用户想住酒店' });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.decisionCode).toBeUndefined();
      expect(outcome.value.intent).toBe('find_hotel');
    }
  });
});
