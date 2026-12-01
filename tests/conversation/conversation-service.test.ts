/**
 * tests/conversation/conversation-service —— Task 18：多轮状态机、澄清、3 选 1、降级与工具白名单（§4.4 / §8 / §10.4）。
 * 全部离线：分类器为可注入 stub，仓储为内存实现，不触达外网或数据库。
 */
import { describe, expect, it } from 'vitest';
import {
  ConversationMemoryService,
  ConversationService,
  ConversationToolRegistry,
  type ChoiceCandidate,
  type GroundedComposerPort,
  type ShadowDecisionRecord,
} from '../../packages/domain-conversation/src/index.ts';
import { DeepSeekProviderError, StubDeepSeekIntentClassifier } from '../../packages/adapters/src/index.ts';
import {
  FakeClock,
  FakeIds,
  InMemoryConversationRepository,
  InMemoryIntentEventRepository,
  InMemoryMessageRepository,
} from './fakes.ts';

function candidate(id: string, score: number, priceBand?: string): ChoiceCandidate {
  return {
    id,
    kind: 'hotel',
    title: 'T-' + id,
    subtitle: 'S-' + id,
    score,
    payload: priceBand ? { priceBand } : {},
  };
}

function buildHarness(options: {
  composer?: GroundedComposerPort | null;
  composerMode?: 'off' | 'shadow' | 'on';
  shadowSamplePermille?: number;
  policyMode?: 'off' | 'shadow' | 'on';
  onShadowDecision?: (record: ShadowDecisionRecord) => void;
} = {}) {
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
      return [candidate('h1', 3), candidate('h2', 2), candidate('h3', 1)];
    },
  });
  tools.register({
    name: 'hotel.roomTypes.list',
    kind: 'read',
    intents: ['book_hotel'],
    handler: async () => {
      trace.push('hotel.roomTypes.list');
      return [candidate('rt1', 3), candidate('rt2', 2), candidate('rt3', 1)];
    },
  });
  tools.register({
    name: 'food.search',
    kind: 'read',
    intents: ['find_food'],
    handler: async () => {
      trace.push('food.search');
      return [candidate('f1', 1)];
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
    composer: options.composer ?? null,
    composerMode: options.composerMode ?? 'off',
    shadowSamplePermille: options.shadowSamplePermille ?? 0,
    policyMode: options.policyMode ?? 'off',
    ...(options.onShadowDecision ? { onShadowDecision: options.onShadowDecision } : {}),
  });
  return { service, classifier, conversations, messages, intentEvents, tools, trace };
}

async function start(service: ConversationService): Promise<string> {
  const conversation = await service.startConversation({
    visitorId: '11111111-1111-4111-8111-111111111111',
    channel: 'h5',
    locale: 'zh-CN',
  });
  return conversation.id;
}

describe('full turn → 3 选 1', () => {
  it('returns exactly three candidates and moves to awaiting_choice', async () => {
    const { service, trace } = buildHarness();
    const conversationId = await start(service);
    const result = await service.handleTurn({
      conversationId,
      visitorId: '11111111-1111-4111-8111-111111111111',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 入住 2026-10-12 退房',
    });
    expect(result.intent).toBe('find_hotel');
    expect(result.state).toBe('awaiting_choice');
    expect(result.choices).toHaveLength(3);
    expect(result.choiceReason).toBe('normal');
    expect(result.toolName).toBe('hotel.search');
    expect(result.degraded).toBe(false);
    expect(trace).toEqual(['hotel.search']);
  });

  it('exposes insufficient_supply instead of padding to three', async () => {
    const { service } = buildHarness();
    const conversationId = await start(service);
    const result = await service.handleTurn({
      conversationId,
      visitorId: '11111111-1111-4111-8111-111111111111',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找餐厅 好吃的',
    });
    expect(result.choices).toHaveLength(1);
    expect(result.choiceReason).toBe('insufficient_supply');
  });
});

describe('clarification flow', () => {
  it('asks exactly one most-necessary question, then falls back after two failures', async () => {
    const { service } = buildHarness();
    const conversationId = await start(service);
    const first = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆',
    });
    expect(first.state).toBe('clarifying');
    expect(first.missingSlots).toEqual(['checkIn', 'checkOut']);
    expect(first.message.text).toContain('入住日期');

    const second = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '找宾馆',
    });
    expect(second.state).toBe('clarifying');

    const third = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm3',
      locale: 'zh-CN',
      text: '找宾馆',
    });
    expect(third.state).toBe('human_fallback');
    expect(third.fallback.mode).toBe('human');
    expect(third.fallback.code).toBe('KTT_2201');
  });

  it('carries slots across turns (memory)', async () => {
    const { service } = buildHarness();
    const conversationId = await start(service);
    await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 入住',
    });
    const result = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-12 退房',
    });
    expect(result.slots.checkIn).toBe('2026-10-10');
    expect(result.slots.checkOut).toBe('2026-10-12');
    expect(result.state).toBe('awaiting_choice');
  });
});

describe('degradation chain', () => {
  it('falls back to keyword rules when the model is unavailable (no error thrown)', async () => {
    const { service, classifier, trace } = buildHarness();
    const conversationId = await start(service);
    classifier.failNext(new DeepSeekProviderError('DEEPSEEK_NETWORK_ERROR', 'down'));
    const result = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆',
    });
    expect(result.degraded).toBe(true);
    expect(result.intent).toBe('find_hotel');
    expect(result.fallback.mode).toBe('rules');
    expect(result.fallback.code).toBe('KTT_2401');
    expect(result.state).toBe('clarifying');
    expect(trace).toEqual([]);
  });

  it('falls back when the model returns illegal output', async () => {
    const { service, classifier } = buildHarness();
    const conversationId = await start(service);
    classifier.respondNext({ intent: 'steal_money', confidence: 0.99, slots: {}, missingRequiredSlots: [], safety: 'ok' });
    const result = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '我要预订 2026-10-10 2026-10-12 2间房',
    });
    expect(result.degraded).toBe(true);
    expect(result.intent).toBe('book_hotel');
    expect(result.state).toBe('awaiting_choice');
  });

  it('returns guidance (not human fallback) on the first undecidable turn, then human after two clarifications', async () => {
    const { service } = buildHarness();
    const conversationId = await start(service);
    const first = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: 'asdf qwerty zzz',
    });
    expect(first.state).toBe('listening');
    expect(first.fallback.mode).toBe('shortcuts');
    expect(first.fallback.code).toBe('KTT_2201');
    expect(first.fallback.shortcuts.length).toBeGreaterThanOrEqual(5);
    expect(first.intent).toBeNull();
    expect(first.message.text).toContain('住宿');
    expect(first.message.text).not.toContain('转人工');

    const second = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: 'zzz qqq',
    });
    expect(second.state).toBe('listening');

    const third = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm3',
      locale: 'zh-CN',
      text: 'zzz qqq',
    });
    expect(third.state).toBe('human_fallback');
    expect(third.fallback.mode).toBe('human');
  });

  it('never forwards sensitive numbers to the model', async () => {
    const { service, classifier } = buildHarness();
    const conversationId = await start(service);
    const secret = '110101199003072316';
    const result = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '我的身份证 ' + secret + ' 帮我翻译',
    });
    expect(result.state).toBe('human_fallback');
    const sent = classifier.calls[0]?.text ?? '';
    expect(sent.includes(secret)).toBe(false);
    expect(sent).toContain('[REDACTED_ID]');
  });
});

describe('ASR low confidence', () => {
  it('requires transcript confirmation and does not execute tools', async () => {
    const { service, trace } = buildHarness();
    const conversationId = await start(service);
    const result = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 2026-10-12',
      asrConfidence: 0.5,
    });
    expect(result.requiresTranscriptConfirmation).toBe(true);
    expect(result.state).toBe('clarifying');
    expect(trace).toEqual([]);
  });
});

describe('choice resolution and write guard', () => {
  it('completes a read-intent conversation on selection without invoking write tools', async () => {
    const { service, trace } = buildHarness();
    const conversationId = await start(service);
    const first = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 2026-10-12',
    });
    const chosen = first.choices[0];
    expect(chosen).toBeDefined();
    const selected = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '',
      selectedChoiceId: chosen?.id ?? '',
    });
    expect(selected.state).toBe('completed');
    expect(selected.toolName).toBeNull();
    expect(trace).toEqual(['hotel.search']);
  });

  it('executes the whitelisted write tool only through explicit selection', async () => {
    const { service, trace } = buildHarness();
    const conversationId = await start(service);
    const first = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '预订 2026-10-10 2026-10-12 2间房',
    });
    expect(first.intent).toBe('book_hotel');
    expect(first.state).toBe('awaiting_choice');
    expect(trace).toEqual(['hotel.roomTypes.list']);
    const chosen = first.choices[0];
    const selected = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '',
      selectedChoiceId: chosen?.id ?? '',
    });
    expect(selected.state).toBe('completed');
    // 小二哥智能层 v1 · Phase 0 边界修复：对话层无写能力，
    // 选择住宿候选只做确认，绝不创建订单/hold。
    expect(selected.toolName).toBeNull();
    expect(trace).toEqual(['hotel.roomTypes.list']);
  });
});

describe('slot date normalization (Task 26)', () => {
  it('模型给出自然语言日期 + 时长时，归一为 ISO 并直接执行工具（不再追问）', async () => {
    const { service, classifier, trace } = buildHarness();
    const conversationId = await start(service);
    // FakeClock = 2026-10-08T10:00:00Z → Asia/Shanghai 2026-10-08 18:00 → 明天 = 2026-10-09。
    classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '明天', checkOut: '住两晚' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const result = await service.handleTurn({
      conversationId,
      visitorId: '11111111-1111-4111-8111-111111111111',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 明天 住两晚',
    });
    expect(result.slots.checkIn).toBe('2026-10-09');
    expect(result.slots.checkOut).toBe('2026-10-11');
    expect(result.state).toBe('awaiting_choice');
    expect(result.missingSlots).toEqual([]);
    expect(trace).toEqual(['hotel.search']);
  });

  it('无法归一的日期视为未填，进入澄清而不是把原文执行到下游', async () => {
    const { service, classifier, trace } = buildHarness();
    const conversationId = await start(service);
    classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '下个月吧' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const result = await service.handleTurn({
      conversationId,
      visitorId: '11111111-1111-4111-8111-111111111111',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 下个月吧',
    });
    expect(result.state).toBe('clarifying');
    expect(result.missingSlots).toContain('checkIn');
    expect(result.slots.checkIn).toBeUndefined();
    expect(trace).toEqual([]);
  });
});

/* ── 智能层 v1 §6.5：Composer 只在值得解释时调用，失败完全回退 ───────────── */

function fakeComposer(result: Awaited<ReturnType<GroundedComposerPort['compose']>>['result']) {
  let calls = 0;
  const composer: GroundedComposerPort = {
    model: 'fake-composer',
    async compose() {
      calls += 1;
      return {
        result,
        meta: { modelName: 'fake-composer', promptVersion: 'composer-v1', latencyMs: 3, ok: result !== null },
      };
    },
  };
  return { composer, calls: () => calls };
}

describe('grounded composer wiring', () => {
  it('mode=off 时不调用 Composer，且不产生 compose 元数据', async () => {
    const fake = fakeComposer(null);
    const { service } = buildHarness({ composer: fake.composer, composerMode: 'off' });
    const conversationId = await start(service);
    const result = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 入住 2026-10-12 退房，哪个更便宜',
    });
    expect(fake.calls()).toBe(0);
    expect(result.message.structured.compose).toBeUndefined();
    expect(result.toolName).toBe('hotel.search');
  });

  it('mode=on 但 Composer 失败时，话术与候选完全回退模板', async () => {
    const fake = fakeComposer(null);
    const { service } = buildHarness({ composer: fake.composer, composerMode: 'on' });
    const conversationId = await start(service);
    const result = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 入住 2026-10-12 退房，哪个更便宜',
    });
    expect(fake.calls()).toBe(1);
    expect(result.choices.length).toBeGreaterThan(0);
    expect(result.toolName).toBe('hotel.search');
    expect(result.message.text).not.toBe('');
    const compose = result.message.structured.compose as Record<string, unknown> | undefined;
    expect(compose?.validationOutcome).toBe('no_result');
  });

  it('mode=shadow 且未采样时不调用 Composer', async () => {
    const fake = fakeComposer(null);
    const { service } = buildHarness({ composer: fake.composer, composerMode: 'shadow', shadowSamplePermille: 0 });
    const conversationId = await start(service);
    const result = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 入住 2026-10-12 退房，哪个更便宜',
    });
    expect(fake.calls()).toBe(0);
    expect(result.message.structured.compose).toBeUndefined();
  });

  it('澄清阶段不会被 Composer 干扰', async () => {
    const fake = fakeComposer(null);
    const { service } = buildHarness({ composer: fake.composer, composerMode: 'on' });
    const conversationId = await start(service);
    const result = await service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆',
    });
    expect(result.state).toBe('clarifying');
    expect(fake.calls()).toBe(0);
  });
});

describe('turn policy：不重复追问', () => {
  it('policy=on 时第二轮改问退房日期，而不是重复入住日期', async () => {
    const h = buildHarness({ policyMode: 'on' });
    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: {},
      missingRequiredSlots: ['checkIn', 'checkOut'],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    const first = await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆',
    });
    expect(first.state).toBe('clarifying');
    expect(first.message.text).toContain('入住日期');

    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '2026-11-07' },
      missingRequiredSlots: ['checkOut'],
      safety: 'ok',
    });
    const second = await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '明天入住，退房还没定',
    });
    expect(second.state).toBe('clarifying');
    expect(second.message.text).toContain('退房日期');
    expect(second.message.text).not.toContain('入住日期');
  });
});
describe('act=compare 路由', () => {
  it('policy=on 且模型要求 compare 时，即使候选差异大也调用 Composer', async () => {
    const fake = fakeComposer(null);
    const h = buildHarness({ composer: fake.composer, composerMode: 'on', policyMode: 'on' });
    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '2026-10-10', checkOut: '2026-10-12' },
      missingRequiredSlots: [],
      safety: 'ok',
      act: 'compare',
    });
    const conversationId = await start(h.service);
    const result = await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 入住 2026-10-12 退房',
    });
    expect(fake.calls()).toBe(1);
    expect(result.choices.length).toBeGreaterThan(0);
  });
});
describe('建议值（proposals）展示与确认', () => {
  it('展示建议值，用户明确同意后才写入槽位', async () => {
    const h = buildHarness({ policyMode: 'on' });
    h.classifier.respondNext({
      intent: 'book_hotel',
      confidence: 0.92,
      slots: { checkIn: '2026-10-10', checkOut: '2026-10-12' },
      missingRequiredSlots: ['roomCount'],
      safety: 'ok',
      proposals: [{ slot: 'roomCount', value: 1, basis: 'product_default', requiresConfirmation: true }],
    });
    const conversationId = await start(h.service);
    const first = await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '订宾馆 2026-10-10 到 2026-10-12',
    });
    expect(first.state).toBe('clarifying');
    expect(first.message.text).toContain('可以先按「1」');
    // 未确认前不得写入
    expect(first.slots.roomCount).toBeUndefined();

    h.classifier.respondNext({
      intent: 'book_hotel',
      confidence: 0.92,
      slots: { checkIn: '2026-10-10', checkOut: '2026-10-12' },
      missingRequiredSlots: ['roomCount'],
      safety: 'ok',
    });
    const second = await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '好',
    });
    expect(second.slots.roomCount).toBe(1);
    expect(second.state).not.toBe('clarifying');
  });

  it('用户拒绝后不再重复建议同一个值', async () => {
    const h = buildHarness({ policyMode: 'on' });
    const proposal = [{ slot: 'roomCount', value: 1, basis: 'product_default', requiresConfirmation: true }];
    h.classifier.respondNext({
      intent: 'book_hotel',
      confidence: 0.92,
      slots: { checkIn: '2026-10-10', checkOut: '2026-10-12' },
      missingRequiredSlots: ['roomCount'],
      safety: 'ok',
      proposals: proposal,
    });
    const conversationId = await start(h.service);
    await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '订宾馆 2026-10-10 到 2026-10-12',
    });
    h.classifier.respondNext({
      intent: 'book_hotel',
      confidence: 0.92,
      slots: { checkIn: '2026-10-10', checkOut: '2026-10-12' },
      missingRequiredSlots: ['roomCount'],
      safety: 'ok',
      proposals: proposal,
    });
    const second = await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '不用',
    });
    expect(second.slots.roomCount).toBeUndefined();
    expect(second.message.text).not.toContain('可以先按「1」');
  });
});
describe('policy shadow（§7.6）', () => {
  it('shadow 不改变用户可见输出，只记录脱敏决策', async () => {
    const records: Array<Record<string, unknown>> = [];
    const shadow = buildHarness({
      policyMode: 'shadow',
      shadowSamplePermille: 1000,
      onShadowDecision: (record) => records.push(record as unknown as Record<string, unknown>),
    });
    const off = buildHarness();
    const shadowConversation = await start(shadow.service);
    const offConversation = await start(off.service);
    const command = (conversationId: string) => ({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN' as const,
      text: '找宾馆 2026-10-10 入住 2026-10-12 退房',
    });
    const shadowed = await shadow.service.handleTurn(command(shadowConversation));
    const baseline = await off.service.handleTurn(command(offConversation));

    expect(shadowed.message.text).toBe(baseline.message.text);
    expect(shadowed.state).toBe(baseline.state);
    expect(shadowed.choices.length).toBe(baseline.choices.length);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ intent: 'find_hotel', missingCount: 0 });
    // 脱敏：不得包含原始文本
    expect(JSON.stringify(records[0])).not.toContain('找宾馆');
  });

  it('采样率为 0 时不记录', async () => {
    const records: unknown[] = [];
    const h = buildHarness({
      policyMode: 'shadow',
      shadowSamplePermille: 0,
      onShadowDecision: (record) => records.push(record),
    });
    const conversationId = await start(h.service);
    await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 入住 2026-10-12 退房',
    });
    expect(records).toHaveLength(0);
  });
});
describe('shadow 覆盖早退分支', () => {
  it('非业务意图（social）也会记录 refuse，而不是被早退吞掉', async () => {
    const records: Array<Record<string, unknown>> = [];
    const h = buildHarness({
      policyMode: 'shadow',
      shadowSamplePermille: 1000,
      onShadowDecision: (record) => records.push(record as unknown as Record<string, unknown>),
    });
    const conversationId = await start(h.service);
    await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '你好',
    });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ act: 'refuse' });
  });

  it('低置信度业务意图也会被记录（不会被 low-confidence 早退吞掉）', async () => {
    const records: Array<Record<string, unknown>> = [];
    const h = buildHarness({
      policyMode: 'shadow',
      shadowSamplePermille: 1000,
      onShadowDecision: (record) => records.push(record as unknown as Record<string, unknown>),
    });
    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.3,
      slots: {},
      missingRequiredSlots: ['checkIn', 'checkOut'],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '嗯…住的地方',
    });
    expect(records).toHaveLength(1);
    expect(Number(records[0].confidence)).toBeLessThan(0.55);
  });
});
describe('槽位冲突确认（§7.2，on 模式）', () => {
  const turn = (conversationId: string, clientMessageId: string, text: string) => ({
    conversationId,
    visitorId: 'v1',
    clientMessageId,
    locale: 'zh-CN' as const,
    text,
  });

  function prepare() {
    const h = buildHarness({ policyMode: 'on' });
    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '2026-11-07', checkOut: '2026-11-09' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    return h;
  }

  it('隐式改值 → 追问确认，不直接检索', async () => {
    const h = prepare();
    const conversationId = await start(h.service);
    await h.service.handleTurn(turn(conversationId, 'm1', '找宾馆 2026-11-07 入住 2026-11-09 退房'));

    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '2026-11-08' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const second = await h.service.handleTurn(turn(conversationId, 'm2', '2026-11-08 入住'));

    expect(second.state).toBe('clarifying');
    expect(second.message.text).toContain('改成了');
    expect(second.message.text).toContain('确认按');
    expect(second.toolName).toBeNull();
  });

  it('用户否认 → 回滚到原来的值并继续', async () => {
    const h = prepare();
    const conversationId = await start(h.service);
    await h.service.handleTurn(turn(conversationId, 'm1', '找宾馆 2026-11-07 入住 2026-11-09 退房'));
    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '2026-11-08' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    await h.service.handleTurn(turn(conversationId, 'm2', '2026-11-08 入住'));

    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: {},
      missingRequiredSlots: ['checkIn'],
      safety: 'ok',
    });
    const third = await h.service.handleTurn(turn(conversationId, 'm3', '不用'));
    expect(third.slots.checkIn).toBe('2026-11-07');
    expect(third.state).not.toBe('clarifying');
    expect(third.toolName).toBe('hotel.search');
  });

  it('明确的纠正措辞不触发确认', async () => {
    const h = prepare();
    const conversationId = await start(h.service);
    await h.service.handleTurn(turn(conversationId, 'm1', '找宾馆 2026-11-07 入住 2026-11-09 退房'));

    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '2026-11-08' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const second = await h.service.handleTurn(turn(conversationId, 'm2', '不对，改成 2026-11-08 入住'));
    expect(second.slots.checkIn).toBe('2026-11-08');
    expect(second.state).not.toBe('clarifying');
  });
});
describe('非检索意图的确定性指引（对话层零写）', () => {
  const turn = (conversationId: string, text: string, locale: 'zh-CN' | 'ru-RU' | 'kk-KZ' = 'zh-CN') => ({
    conversationId,
    visitorId: 'v1',
    clientMessageId: 'm1',
    locale,
    text,
  });

  it('查订单不再检索候选，直接给下一步指引', async () => {
    const h = buildHarness();
    h.classifier.respondNext({
      intent: 'track_order',
      confidence: 0.95,
      slots: { orderNo: 'A123' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    const result = await h.service.handleTurn(turn(conversationId, '我的订单到哪了'));
    expect(result.toolName).toBeNull();
    expect(result.state).toBe('completed');
    expect(result.message.text).toContain('我的订单');
    expect(h.trace).toEqual([]);
  });

  it('翻译走指引路径，不返回「没有候选」', async () => {
    const h = buildHarness();
    h.classifier.respondNext({
      intent: 'translate_short_text',
      confidence: 0.95,
      slots: { text: 'привет' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    const result = await h.service.handleTurn(turn(conversationId, 'переведи привет', 'ru-RU'));
    expect(result.message.text).not.toContain('候选');
    // 语言脚本守卫：俄语会话不得出现中文
    expect(result.message.text).not.toMatch(/[\u4e00-\u9fff]/);
    expect(result.message.text).toMatch(/[\u0400-\u04ff]/);
  });

  it('取消叫车不执行任何写操作', async () => {
    const h = buildHarness();
    h.classifier.respondNext({
      intent: 'cancel_ride',
      confidence: 0.95,
      slots: {},
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    const result = await h.service.handleTurn(turn(conversationId, '取消我的叫车单'));
    expect(result.toolName).toBeNull();
    expect(result.state).toBe('completed');
    expect(h.trace).toEqual([]);
  });

  it('打电话给商家不检索候选也不拨号', async () => {
    const h = buildHarness();
    h.classifier.respondNext({
      intent: 'call_merchant',
      confidence: 0.95,
      slots: { merchantRef: 'm-1' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    const result = await h.service.handleTurn(turn(conversationId, '打给这家店'));
    expect(result.toolName).toBeNull();
    expect(result.state).toBe('completed');
  });
});
describe('单回合 LLM 调用上限（≤2）', () => {
  it('分类 1 次 + Composer 1 次，合计不超过 2 次', async () => {
    const fake = fakeComposer(null);
    const h = buildHarness({ composer: fake.composer, composerMode: 'on', policyMode: 'on' });
    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '2026-10-10', checkOut: '2026-10-12' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 入住 2026-10-12 退房，哪家更便宜',
    });
    expect(h.classifier.calls.length).toBe(1);
    expect(fake.calls()).toBe(1);
    expect(h.classifier.calls.length + fake.calls()).toBeLessThanOrEqual(2);
  });

  it('澄清路径不触发 Composer，总调用数仍为 1', async () => {
    const fake = fakeComposer(null);
    const h = buildHarness({ composer: fake.composer, composerMode: 'on', policyMode: 'on' });
    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: {},
      missingRequiredSlots: ['checkIn', 'checkOut'],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    await h.service.handleTurn({
      conversationId,
      visitorId: 'v1',
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆',
    });
    expect(fake.calls()).toBe(0);
    expect(h.classifier.calls.length + fake.calls()).toBeLessThanOrEqual(2);
  });
});
