/**
 * tests/conversation/task33 —— Task 33 对话体验（ARCH_SPEC v1.0.16 §4.4 / §10.4.2）。
 * 覆盖：非业务意图首轮不转人工、guidance、refinement 快照内重筛与耗尽、每轮仅 1 次分类调用。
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

function candidate(
  id: string,
  score: number,
  payload: Record<string, unknown> = {},
): ChoiceCandidate {
  return { id, kind: 'hotel', title: 'T-' + id, subtitle: 'S-' + id, score, payload };
}

function buildHarness() {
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
      return [
        candidate('h1', 10, { priceFen: 300, distanceMeters: 900 }),
        candidate('h2', 9, { priceFen: 400, distanceMeters: 800 }),
        candidate('h3', 8, { priceFen: 500, distanceMeters: 700 }),
        candidate('h4', 7, { priceFen: 200, distanceMeters: 600 }),
        candidate('h5', 6, { priceFen: 100, distanceMeters: 500 }),
      ];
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
  return { service, classifier, conversations, messages, trace };
}

async function start(service: ConversationService, locale: 'zh-CN' | 'ru-RU' = 'zh-CN'): Promise<string> {
  const conversation = await service.startConversation({
    visitorId: '11111111-1111-4111-8111-111111111111',
    channel: 'h5',
    locale,
  });
  return conversation.id;
}

const VISITOR = '11111111-1111-4111-8111-111111111111';

async function findHotel(service: ConversationService, conversationId: string) {
  return service.handleTurn({
    conversationId,
    visitorId: VISITOR,
    clientMessageId: 'find-1',
    locale: 'zh-CN',
    text: '找宾馆 2026-10-10 入住 2026-10-12 退房',
  });
}

function refinement(priceDirection: 'lower' | null, distanceDirection: 'nearer' | null, operation: 'filter' | 'exclude_shown' = 'filter') {
  return {
    intent: 'refine_choices' as const,
    confidence: 0.9,
    slots: {},
    missingRequiredSlots: [],
    safety: 'ok' as const,
    refinement: { operation, priceDirection, distanceDirection, excludeChoiceIds: [] },
  };
}

describe('Task 33 非业务意图首轮体验', () => {
  const cases: Array<{ text: string; intent: string }> = [
    { text: '你好', intent: 'social' },
    { text: '谢谢', intent: 'social' },
    { text: '今天天气怎么样', intent: 'unsupported_topic' },
    { text: '有什么推荐', intent: 'capability_help' },
  ];

  for (const item of cases) {
    it(item.text + ' → 首轮给出能力引导/澄清，绝不转人工', async () => {
      const { service } = buildHarness();
      const conversationId = await start(service);
      const result = await service.handleTurn({
        conversationId,
        visitorId: VISITOR,
        clientMessageId: 'm1',
        locale: 'zh-CN',
        text: item.text,
      });
      expect(result.intent).toBe(item.intent);
      expect(result.state).not.toBe('human_fallback');
      expect(result.message.text).not.toContain('转人工');
      expect(result.message.text.length).toBeGreaterThan(0);
      if (item.intent !== 'social') {
        expect(result.message.text).toContain('住宿');
      }
    });
  }

  it('低置信度首轮返回 guidance（含支持范围与快捷方式），连续 2 次后才人工', async () => {
    const { service, classifier } = buildHarness();
    const conversationId = await start(service);
    const first = await service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: 'asdf qwerty zzz',
    });
    expect(first.state).toBe('listening');
    expect(first.fallback.shortcuts.length).toBeGreaterThanOrEqual(5);
    expect(first.message.text).toContain('住宿');
    expect(first.message.text).not.toContain('转人工');
    await service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: 'zzz qqq',
    });
    const third = await service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm3',
      locale: 'zh-CN',
      text: 'zzz qqq',
    });
    expect(third.state).toBe('human_fallback');
    expect(classifier.calls).toHaveLength(3);
  });

  it('ru-RU social 话术保持俄语，不混入中文', async () => {
    const { service } = buildHarness();
    const conversationId = await start(service, 'ru-RU');
    const result = await service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'ru-RU',
      text: 'привет',
    });
    expect(result.intent).toBe('social');
    expect(/[\u3400-\u9fff]/.test(result.message.text)).toBe(false);
    expect(result.message.text.trim().length).toBeGreaterThan(0);
  });
});

describe('Task 33 refinement：只在候选快照内重筛', () => {
  it('便宜点的 → 结果 ⊆ 上一轮候选，按真实价格升序', async () => {
    const { service, classifier, trace } = buildHarness();
    const conversationId = await start(service);
    const first = await findHotel(service, conversationId);
    const firstIds = (first.message.structured.choiceSnapshot as { candidateIds: string[] }).candidateIds;
    expect(firstIds).toEqual(['h1', 'h2', 'h3', 'h4', 'h5']);
    classifier.respondNext(refinement('lower', null));
    const result = await service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '有没有便宜点的',
    });
    const ids = result.choices.map((choice) => choice.id);
    expect(result.intent).toBe('refine_choices');
    expect(result.choiceReason).toBe('refinement');
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(firstIds).toContain(id);
    expect(ids).toEqual(['h5', 'h4']);
    expect(trace).toEqual(['hotel.search']);
  });

  it('近一点的 → 只在原集合内按真实距离升序', async () => {
    const { service, classifier } = buildHarness();
    const conversationId = await start(service);
    const first = await findHotel(service, conversationId);
    classifier.respondNext(refinement(null, 'nearer'));
    const result = await service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '近一点的',
    });
    const firstIds = (first.message.structured.choiceSnapshot as { candidateIds: string[] }).candidateIds;
    expect(result.choices.map((choice) => choice.id)).toEqual(['h5', 'h4']);
    for (const choice of result.choices) expect(firstIds).toContain(choice.id);
  });

  it('换一家 → 只排除已展示项取后续；耗尽 → refinement_exhausted + listening', async () => {
    const { service, classifier } = buildHarness();
    const conversationId = await start(service);
    await findHotel(service, conversationId);
    classifier.respondNext(refinement(null, null, 'exclude_shown'));
    const swapped = await service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '换一家',
    });
    expect(swapped.choices.map((choice) => choice.id)).toEqual(['h4', 'h5']);
    expect(swapped.state).toBe('awaiting_choice');

    classifier.respondNext(refinement(null, null, 'exclude_shown'));
    const exhausted = await service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm3',
      locale: 'zh-CN',
      text: '再看看',
    });
    expect(exhausted.choiceReason).toBe('refinement_exhausted');
    expect(exhausted.choices).toEqual([]);
    expect(exhausted.state).toBe('listening');
    expect(exhausted.message.text).toContain('放宽');
  });

  it('excludeChoiceIds 不在快照内 → 一次具体澄清，不新检索', async () => {
    const { service, classifier, trace } = buildHarness();
    const conversationId = await start(service);
    await findHotel(service, conversationId);
    classifier.respondNext({
      ...refinement(null, null, 'exclude_shown'),
      refinement: {
        operation: 'exclude_shown',
        priceDirection: null,
        distanceDirection: null,
        excludeChoiceIds: ['ghost-id'],
      },
    });
    const result = await service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '换一家',
    });
    expect(result.choiceReason).toBe('refinement_invalid');
    expect(result.state).toBe('clarifying');
    expect(result.message.text.length).toBeGreaterThan(0);
    expect(trace).toEqual(['hotel.search']);
  });

  it('每轮只有一次意图分类调用', async () => {
    const { service, classifier } = buildHarness();
    const conversationId = await start(service);
    await findHotel(service, conversationId);
    classifier.respondNext(refinement('lower', null));
    await service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '便宜点',
    });
    expect(classifier.calls).toHaveLength(2);
  });
});

describe('Task 33 人工兜底边界', () => {
  it('只有敏感信息与澄清达上限才转人工', async () => {
    const { service } = buildHarness();
    const conversationId = await start(service);
    const sensitive = await service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '我的身份证 110101199003072316 帮我找宾馆',
    });
    expect(sensitive.state).toBe('human_fallback');
    expect(sensitive.fallback.reason).toBe('sensitive');
  });
});
