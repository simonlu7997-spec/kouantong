/**
 * 契约测试：§7.9 assistant.text 结构化结果复用 §7.3 Schema（ARCH_SPEC v1.0.4）。
 *
 * 目标：证明新增字段**没有另建一套** WS 专用定义，而是字面复用 conversationMessageDataSchema 的同名字段；
 * 候选上限仍为 3；新增字段可选以兼容旧服务端（旧事件仍可解析）。
 */
import { describe, expect, it } from 'vitest';
import { assistantStructuredResultSchema, assistantTextSchema, publicApi } from '../../packages/contracts/src/index.ts';

const shape = publicApi.conversationMessageDataSchema.shape;

describe('§7.9 assistant.text 结构化结果复用 §7.3 Schema', () => {
  it('assistantStructuredResultSchema 的字段是 §7.3 同名 Schema 的同一实例（非复制）', () => {
    expect(assistantStructuredResultSchema.shape.assistantMessage).toBe(shape.assistantMessage);
    expect(assistantStructuredResultSchema.shape.state).toBe(shape.state);
    expect(assistantStructuredResultSchema.shape.intent).toBe(shape.intent);
    expect(assistantStructuredResultSchema.shape.missingSlots).toBe(shape.missingSlots);
    expect(assistantStructuredResultSchema.shape.choices).toBe(shape.choices);
  });

  it('assistant.text 的 fallback 与结构化字段同样复用 §7.3（同一实例）', () => {
    // fallback 为必填 → 同一实例；新增字段为可选（兼容旧服务端）→ 解包后必须仍是 §7.3 同一实例。
    expect(assistantTextSchema.shape.fallback).toBe(shape.fallback);
    expect(assistantTextSchema.shape.choices.unwrap()).toBe(shape.choices);
    expect(assistantTextSchema.shape.assistantMessage.unwrap()).toBe(shape.assistantMessage);
    expect(assistantTextSchema.shape.state.unwrap()).toBe(shape.state);
  });

  it('候选上限为 3：3 个通过，4 个被拒', () => {
    const choice = (index: number) => ({
      choiceId: 'c-' + String(index),
      kind: 'hotel' as const,
      title: 'T' + String(index),
      subtitle: null,
      priceFen: 20000,
      reason: 'normal' as const,
    });
    expect(assistantStructuredResultSchema.shape.choices.safeParse([choice(1), choice(2), choice(3)]).success).toBe(true);
    const four = assistantStructuredResultSchema.shape.choices.safeParse([choice(1), choice(2), choice(3), choice(4)]);
    expect(four.success).toBe(false);
  });

  it('旧服务端事件（无新增字段）仍可解析；新服务端事件含结构化字段', () => {
    const legacy = { event: 'assistant.text', requestId: 'r1', sessionId: 's1', locale: 'zh-CN', text: 'hi', fallback: false };
    expect(assistantTextSchema.safeParse(legacy).success).toBe(true);

    const structured = {
      event: 'assistant.text',
      requestId: 'r1',
      sessionId: 's1',
      conversationId: '22222222-2222-4222-8222-222222222222',
      locale: 'zh-CN',
      text: '为您找到 3 个候选',
      assistantMessage: {
        messageId: '77777777-7777-4777-8777-777777777777',
        text: '为您找到 3 个候选',
        locale: 'zh-CN',
        createdAt: '2026-10-09T10:00:02.000Z',
      },
      state: 'awaiting_choice',
      intent: 'find_hotel',
      missingSlots: [],
      choices: [
        { choiceId: 'c1', kind: 'hotel', title: 'A', subtitle: null, priceFen: 20000, reason: 'normal' },
        { choiceId: 'c2', kind: 'hotel', title: 'B', subtitle: 'x', priceFen: 25000, reason: 'normal' },
        { choiceId: 'c3', kind: 'hotel', title: 'C', subtitle: null, priceFen: 30000, reason: 'insufficient_supply' },
      ],
      fallback: false,
    };
    expect(assistantTextSchema.safeParse(structured).success).toBe(true);
  });
});
