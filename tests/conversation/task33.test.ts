/**
 * tests/conversation/task33 —— Task 33（ARCH_SPEC v1.0.16 §4.4 / §10.4.2）
 * 低置信度不得首轮转人工；social / capability_help / unsupported_topic 的安全话术；
 * 候选快照内的确定性 refinement（不新检索）；每轮仍只有一次意图分类调用。
 */
import { describe, expect, it } from 'vitest';
import {
  ConversationMemoryService,
  ConversationService,
  ConversationToolRegistry,
  type ChoiceCandidate,
} from '../../packages/domain-conversation/src/index.ts';
import { StubDeepSeekIntentClassifier } from '../../packages/adapters/src/index.ts';
import {
  FakeClock,
  FakeIds,
  InMemoryConversationRepository,
  InMemoryIntentEventRepository,
  InMemoryMessageRepository,
} from './fakes.ts';

const VISITOR = '11111111-1111-4111-8111-111111111111';

function hotel(id: string, score: number, price: number, distanceMeters: number): ChoiceCandidate {
  return {
    id,
    kind: 'hotel',
    title: 'T-' + id,
    subtitle: 'S-' + id,
    score,
    payload: { price, distanceMeters },
  };
}

function buildHarness(candidates: ChoiceCandidate[] = [
  hotel('h1', 5, 300, 500),
  hotel('h2', 4, 200, 300),
  hotel('h3', 3, 100, 100),
  hotel('h4', 2, 50, 50),
  hotel('h5', 1, 400, 800),
]) {
  const clock = new FakeClock();
  const ids = new FakeIds();
  const conversations = new InMemoryConversationRepository();
  const messages = new InMemoryMessageRepository();
  const intentEvents = new InMemoryIntentEventRepository();
  const classifier = new StubDeepSeekIntentClassifier();
  const trace: string[] = [];
  const tools = new ConversationToolRegistry();
  tools.register({
    name: 'hotel.search',
    kind: 'read',
    intents: ['find_hotel'],
    handler: async () => {
      trace.push('hotel.search');
      return candidates;
    },
  });
  const service = new ConversationService({
    classifier,
    tools,
    conversations,
    messages,
    intentEvents,
    clock,
    ids,
    memory: new ConversationMemoryService({ messages }),
  });
  return { service, classifier, conversations, messages, intentEvents, trace };
}

async function start(service: ConversationService, locale: 'zh-CN' | 'ru-RU' | 'kk-KZ' = 'zh-CN') {
  const conversation = await service.startConversation({ visitorId: VISITOR, channel: 'h5', locale });
  return conversation.id;
}

function turn(
  service: ConversationService,
  conversationId: string,
  text: string,
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ' = 'zh-CN',
  selectedChoiceId?: string,
) {
  return service.handleTurn({
    conversationId,
    visitorId: VISITOR,
    clientMessageId: 'm-' + String(Math.random()).slice(2),
    locale,
    text,
    ...(selectedChoiceId ? { selectedChoiceId } : {}),
  });
}

function sentenceCount(value: string): number {
  return value
    .split(/[。．.!?！？…\n\r]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0).length;
}

async function presentCandidates(ctx: ReturnType<typeof buildHarness>) {
  const conversationId = await start(ctx.service);
  const first = await ctx.service.handleTurn({
    conversationId,
    visitorId: VISITOR,
    clientMessageId: 'seed',
    locale: 'zh-CN',
    text: '找宾馆 2026-10-10 入住 2026-10-12 退房',
  });
  expect(first.state).toBe('awaiting_choice');
  return { conversationId, first };
}

function refinement(overrides: Record<string, unknown>) {
  return {
    intent: 'refine_choices',
    confidence: 0.95,
    slots: {},
    missingRequiredSlots: [],
    safety: 'ok',
    refinement: {
      operation: 'filter',
      priceDirection: null,
      distanceDirection: null,
      excludeChoiceIds: [],
      ...overrides,
    },
  };
}

describe('§10.4.2 首轮不得转人工', () => {
  const cases: Array<[string, string]> = [
    ['你好', 'social'],
    ['谢谢', 'social'],
    ['今天天气怎么样', 'unsupported_topic'],
    ['有什么推荐', 'capability_help'],
  ];

  for (const [text, expected] of cases) {
    it(`"` + text + `" 首轮给能力引导/澄清问句，不转人工`, async () => {
      const ctx = buildHarness();
      const conversationId = await start(ctx.service);
      const result = await turn(ctx.service, conversationId, text);

      expect(result.intent === expected || result.intent === null || result.structured.kind === 'guidance').toBe(true);
      expect(result.state).not.toBe('human_fallback');
      expect(result.message.text).not.toContain('转人工');
      expect(result.message.text.length).toBeGreaterThan(0);
      expect(result.state === 'human_fallback').toBe(false);
    });
  }

  it('问候/致谢/能力询问/业务外话题都保持 1–3 句且 ≤360 字符', async () => {
    const ctx = buildHarness();
    for (const text of ['你好', '谢谢', '今天天气怎么样', '有什么推荐']) {
      const conversationId = await start(ctx.service);
      const result = await turn(ctx.service, conversationId, text);
      expect(sentenceCount(result.message.text)).toBeGreaterThanOrEqual(1);
      expect(sentenceCount(result.message.text)).toBeLessThanOrEqual(3);
      expect([...result.message.text].length).toBeLessThanOrEqual(360);
    }
  });

  it('unsupported_topic 首次保持 listening（不进入 human_fallback）', async () => {
    const ctx = buildHarness();
    const conversationId = await start(ctx.service);
    const result = await turn(ctx.service, conversationId, '今天天气怎么样');
    expect(result.intent).toBe('unsupported_topic');
    expect(result.state).toBe('listening');
  });
});

describe('每轮仅一次意图分类调用', () => {
  it('连续多轮每轮只调用一次分类器（含 refinement）', async () => {
    const ctx = buildHarness();
    const { conversationId } = await presentCandidates(ctx);
    expect(ctx.classifier.calls).toHaveLength(1);
    ctx.classifier.respondNext(refinement({ priceDirection: 'lower' }));
    await turn(ctx.service, conversationId, '有没有便宜点的');
    expect(ctx.classifier.calls).toHaveLength(2);
    ctx.classifier.respondNext(refinement({ operation: 'exclude_shown' }));
    await turn(ctx.service, conversationId, '换一家');
    expect(ctx.classifier.calls).toHaveLength(3);
  });
});

describe('refinement：只在上一轮候选快照内重筛', () => {
  it('"有没有便宜点的" 只返回原集合内更便宜项，且不触发新检索', async () => {
    const ctx = buildHarness();
    const { conversationId, first } = await presentCandidates(ctx);
    // 快照的候选全集 = 工具返回的全部合格候选（不只是已展示的 3 个）。
    const originalIds = new Set(['h1', 'h2', 'h3', 'h4', 'h5']);
    const originalMin = Math.min(
      ...first.choices.map((choice) => Number(choice.payload.price)),
    );

    ctx.classifier.respondNext(refinement({ priceDirection: 'lower' }));
    const result = await turn(ctx.service, conversationId, '有没有便宜点的');

    expect(ctx.trace).toEqual(['hotel.search']);
    expect(result.choices.length).toBeGreaterThan(0);
    for (const choice of result.choices) {
      expect(originalIds.has(choice.id)).toBe(true);
      expect(Number(choice.payload.price)).toBeLessThan(originalMin);
    }
  });

  it('"近一点的" 只在快照内按真实距离排序，结果 ⊆ 原集合', async () => {
    const ctx = buildHarness();
    const { conversationId, first } = await presentCandidates(ctx);
    const originalIds = new Set(['h1', 'h2', 'h3', 'h4', 'h5']);
    const originalMin = Math.min(
      ...first.choices.map((choice) => Number(choice.payload.distanceMeters)),
    );

    ctx.classifier.respondNext(refinement({ priceDirection: null, distanceDirection: 'nearer' }));
    const result = await turn(ctx.service, conversationId, '近一点的');

    expect(ctx.trace).toEqual(['hotel.search']);
    expect(result.choices.length).toBeGreaterThan(0);
    const distances = result.choices.map((choice) => Number(choice.payload.distanceMeters));
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
    for (const choice of result.choices) {
      expect(originalIds.has(choice.id)).toBe(true);
      expect(Number(choice.payload.distanceMeters)).toBeLessThan(originalMin);
    }
  });

  it('"换一家" 只排除已展示项，取快照内后续候选', async () => {
    const ctx = buildHarness();
    const { conversationId, first } = await presentCandidates(ctx);
    const shown = new Set(first.choices.map((choice) => choice.id));

    ctx.classifier.respondNext(refinement({ operation: 'exclude_shown' }));
    const result = await turn(ctx.service, conversationId, '换一家');

    expect(ctx.trace).toEqual(['hotel.search']);
    expect(result.choices.length).toBeGreaterThan(0);
    for (const choice of result.choices) expect(shown.has(choice.id)).toBe(false);
  });

  it('耗尽时唯一行为：choices=[] + refinement_exhausted + listening + guidance', async () => {
    const ctx = buildHarness([hotel('h1', 3, 300, 500), hotel('h2', 2, 200, 300), hotel('h3', 1, 100, 100)]);
    const { conversationId } = await presentCandidates(ctx);

    ctx.classifier.respondNext(refinement({ operation: 'exclude_shown' }));
    const result = await turn(ctx.service, conversationId, '再看看');

    expect(result.choices).toEqual([]);
    expect(result.choiceReason).toBe('refinement_exhausted');
    expect(result.state).toBe('listening');
    expect(result.message.structured.kind).toBe('guidance');
    expect(result.message.text.length).toBeGreaterThan(0);
    expect(ctx.trace).toEqual(['hotel.search']);
  });

  it('excludeChoiceIds 不是 candidateIds 子集 → 一次具体澄清，不新检索', async () => {
    const ctx = buildHarness();
    const { conversationId } = await presentCandidates(ctx);

    ctx.classifier.respondNext(refinement({ excludeChoiceIds: ['not-in-snapshot'] }));
    const result = await turn(ctx.service, conversationId, '换个别的');

    expect(result.choiceReason).toBe('refinement_invalid');
    expect(result.state).toBe('clarifying');
    expect(result.choices).toEqual([]);
    expect(ctx.trace).toEqual(['hotel.search']);
  });
});

describe('话术确定性边界', () => {
  it('含数字/业务事实的模型话术被丢弃，回退 i18n 模板', async () => {
    const ctx = buildHarness();
    const conversationId = await start(ctx.service);
    ctx.classifier.respondNext({
      intent: 'social',
      confidence: 0.95,
      slots: {},
      missingRequiredSlots: [],
      safety: 'ok',
      phrases: { social: '您好，现在有 3 个特价房间，价格 100 元。' },
    });
    const result = await turn(ctx.service, conversationId, '你好');
    expect(result.message.structured.kind).toBe('social');
    expect(result.message.text).not.toMatch(/[0-9]/);
    expect(result.message.text).not.toContain('价格');
    expect(result.message.text).not.toContain('特价');
  });

  it('social 话术超 360 字符被丢弃并回退模板', async () => {
    const ctx = buildHarness();
    const conversationId = await start(ctx.service);
    ctx.classifier.respondNext({
      intent: 'social',
      confidence: 0.95,
      slots: {},
      missingRequiredSlots: [],
      safety: 'ok',
      phrases: { social: '您好。'.repeat(200) },
    });
    const result = await turn(ctx.service, conversationId, '你好');
    expect([...result.message.text].length).toBeLessThanOrEqual(360);
  });
});

describe('human_fallback 只由敏感信息或连续澄清上限触发', () => {
  it('低置信度连续两轮只给 guidance，第三轮才转人工', async () => {
    const ctx = buildHarness();
    const conversationId = await start(ctx.service);
    for (let i = 0; i < 2; i += 1) {
      ctx.classifier.respondNext({
        intent: 'human_help',
        confidence: 0.1,
        slots: {},
        missingRequiredSlots: [],
        safety: 'ok',
      });
      const result = await turn(ctx.service, conversationId, '嗯');
      expect(result.state).not.toBe('human_fallback');
      expect(result.message.structured.kind).toBe('guidance');
      expect(result.message.text).not.toContain('转人工');
    }
    ctx.classifier.respondNext({
      intent: 'human_help',
      confidence: 0.1,
      slots: {},
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const third = await turn(ctx.service, conversationId, '嗯');
    expect(third.state).toBe('human_fallback');
  });

  it('敏感信息 → 安全说明 + human_fallback，且不调用任何工具', async () => {
    const ctx = buildHarness();
    const conversationId = await start(ctx.service);
    ctx.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '2026-10-10', checkOut: '2026-10-12' },
      missingRequiredSlots: [],
      safety: 'sensitive',
      phrases: {},
    });
    const result = await turn(ctx.service, conversationId, '我的护照号是 X');
    expect(result.state).toBe('human_fallback');
    expect(result.message.text.length).toBeGreaterThan(0);
    expect(ctx.trace).toEqual([]);
  });

  it('显式高置信度 human_help 直接转人工', async () => {
    const ctx = buildHarness();
    const conversationId = await start(ctx.service);
    ctx.classifier.respondNext({
      intent: 'human_help',
      confidence: 0.95,
      slots: {},
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const result = await turn(ctx.service, conversationId, '我要人工客服');
    expect(result.state).toBe('human_fallback');
  });
});

describe('三语语言一致', () => {
  it('ru-RU / kk-KZ 的 social 话术只含西里尔字母（无汉字）', async () => {
    const ctx = buildHarness();
    const phrasesByLocale: Record<string, string> = {
      'ru-RU': 'Здравствуйте, я на связи.',
      'kk-KZ': 'Сәлеметсіз бе, мен осындамын.',
    };
    for (const locale of ['ru-RU', 'kk-KZ'] as const) {
      const conversationId = await start(ctx.service, locale);
      ctx.classifier.respondNext({
        intent: 'social',
        confidence: 0.95,
        slots: {},
        missingRequiredSlots: [],
        safety: 'ok',
        phrases: { social: phrasesByLocale[locale] },
      });
      const result = await turn(ctx.service, conversationId, 'привет', locale);
      expect(result.message.locale).toBe(locale);
      expect(/[\u3400-\u9fff]/.test(result.message.text)).toBe(false);
      expect(/[\u0400-\u04ff]/.test(result.message.text)).toBe(true);
    }
  });
});
