/**
 * Task 31 —— §7.3 消息映射的 location / merchantId 投影边界（ARCH_SPEC v1.0.14）。
 *
 * 只覆盖 apps/api/src/bootstrap/conversation-message.ts 这一层映射：
 * 仅**规范化后的商家类候选**（hotel / merchant）才投影 location 与 merchantId；
 * 非商家（含 product → shopping_quote）即使 payload 带坐标或 merchantId 也必须恒为 null。
 */
import { describe, expect, it } from 'vitest';
import { publicApi } from '@ktt/contracts';
import type { ConversationTurnResult } from '@ktt/domain-conversation';
import { toConversationMessageData } from '../src/bootstrap/conversation-message.ts';

const UUID_MERCHANT = '44444444-4444-4444-8444-444444444444';
const UUID_ROOM = '55555555-5555-4555-8555-555555555555';

interface RawChoice {
  id: string;
  kind: string;
  title: string;
  subtitle?: string;
  payload: Record<string, unknown>;
}

function turn(choices: RawChoice[]): ConversationTurnResult {
  return {
    conversationId: '10000000-0000-4000-8000-000000000001',
    state: 'collecting',
    message: { role: 'assistant', locale: 'zh-CN', text: '为您找到候选', structured: {} },
    intent: null,
    confidence: 0.9,
    slots: {},
    missingSlots: [],
    choices: choices.map((choice) => ({
      id: choice.id,
      kind: choice.kind,
      title: choice.title,
      subtitle: choice.subtitle ?? '',
      payload: choice.payload,
    })),
    choiceReason: 'normal',
    fallback: { mode: 'none', code: null, reason: null, shortcuts: [] },
    degraded: false,
    toolName: null,
    requiresTranscriptConfirmation: false,
  } as unknown as ConversationTurnResult;
}

function mapChoices(choices: RawChoice[]) {
  return toConversationMessageData({
    result: turn(choices),
    messageId: '20000000-0000-4000-8000-000000000002',
    createdAt: new Date('2026-10-15T04:00:00.000Z'),
  });
}

describe('§7.3 choice 地图字段投影边界（v1.0.14）', () => {
  it('hotel 候选投影 location 与 merchantId', () => {
    const data = mapChoices([
      {
        id: UUID_ROOM,
        kind: 'hotel',
        title: '口岸示范宾馆',
        subtitle: '标准双床房',
        payload: {
          merchantId: UUID_MERCHANT,
          latitude: 44.2031,
          longitude: 80.4201,
          addressText: '霍尔果斯市友谊路 1 号',
          nightlyPriceFen: 22800,
        },
      },
    ]);
    expect(data.choices[0]?.kind).toBe('hotel');
    expect(data.choices[0]?.merchantId).toBe(UUID_MERCHANT);
    expect(data.choices[0]?.location).toEqual({
      latitude: 44.2031,
      longitude: 80.4201,
      addressText: '霍尔果斯市友谊路 1 号',
    });
    expect(() => publicApi.conversationMessageDataSchema.parse(data)).not.toThrow();
  });

  it('merchant / merchant_card 候选投影 location 与 merchantId', () => {
    const data = mapChoices([
      {
        id: 'choice-merchant-1',
        kind: 'merchant',
        title: '口岸餐厅',
        payload: { merchantId: UUID_MERCHANT, latitude: 44.2, longitude: 80.42 },
      },
      {
        id: 'choice-merchant-2',
        kind: 'merchant_card',
        title: '口岸休闲',
        payload: { merchantId: UUID_MERCHANT, latitude: 44.21, longitude: 80.43 },
      },
    ]);
    expect(data.choices.map((choice) => choice.kind)).toEqual(['merchant', 'merchant']);
    expect(data.choices[0]?.merchantId).toBe(UUID_MERCHANT);
    expect(data.choices[0]?.location).toEqual({ latitude: 44.2, longitude: 80.42, addressText: null });
    expect(data.choices[1]?.merchantId).toBe(UUID_MERCHANT);
    expect(data.choices[1]?.location?.longitude).toBe(80.43);
  });

  it('shopping_quote 候选即使 payload 带坐标与 merchantId 也恒为 null', () => {
    const data = mapChoices([
      {
        id: 'choice-shopping-1',
        kind: 'shopping_quote',
        title: '汽车配件报价',
        payload: { merchantId: UUID_MERCHANT, latitude: 44.2, longitude: 80.42, addressText: '门面 1 号' },
      },
      {
        id: 'choice-product-1',
        kind: 'product',
        title: '商品候选',
        payload: { merchantId: UUID_MERCHANT, latitude: 44.2, longitude: 80.42 },
      },
    ]);
    expect(data.choices.map((choice) => choice.kind)).toEqual(['shopping_quote', 'shopping_quote']);
    for (const choice of data.choices) {
      expect(choice.location).toBeNull();
      expect(choice.merchantId).toBeNull();
    }
    expect(() => publicApi.conversationMessageDataSchema.parse(data)).not.toThrow();
  });

  it('商家类候选坐标无效时 location 为 null，但 merchantId 仍投影', () => {
    const data = mapChoices([
      {
        id: UUID_ROOM,
        kind: 'hotel',
        title: '无坐标宾馆',
        payload: { merchantId: UUID_MERCHANT, latitude: 0, longitude: 0 },
      },
      {
        id: 'choice-merchant-blank',
        kind: 'merchant',
        title: '空白商家 id',
        payload: { merchantId: '   ', latitude: 44.2, longitude: 80.42 },
      },
    ]);
    expect(data.choices[0]?.location).toBeNull();
    expect(data.choices[0]?.merchantId).toBe(UUID_MERCHANT);
    expect(data.choices[1]?.location).toEqual({ latitude: 44.2, longitude: 80.42, addressText: null });
    expect(data.choices[1]?.merchantId).toBeNull();
  });
});
