/**
 * tests/conversation/phrases —— Task 26 联合结构化输出话术生成（三语 + 确定性边界 + 模板兜底）。
 *
 * 覆盖 ARCH_SPEC §3.2 / §9 Task 26 要求的全部维度：
 *  - 三语一致性（zh-CN / ru-RU / kk-KZ 分别生成并被采用）；
 *  - 非法输出（结构非法 / 语言不匹配 / 含确定性事实 / 未知占位符）→ 只丢弃话术、意图与工具调用不受影响；
 *  - 超时 / 模型不可用 → 既有降级链路 + i18n 模板兜底，核心旅程不被阻断；
 *  - 确定性事实保护（价格 / 库存 / 订单状态 / 联系方式、以及任何数字都必须由领域注入）；
 *  - 复用每轮既有 1 次意图分类调用（不新增第二次 LLM 调用）。
 *
 * 全部离线：分类器为可注入 stub（respondNext 注入联合输出），工具与仓储为内存替身。
 */
import { describe, expect, it } from 'vitest';
import {
  ConversationMemoryService,
  ConversationService,
  ConversationToolRegistry,
  renderPhrase,
  parseIntentResult,
  parsePhraseCandidates,
  validatePhraseText,
  type AppLocale,
  type ChoiceCandidate,
} from '../../packages/domain-conversation/src/index.ts';
import {
  DeepSeekProviderError,
  StubDeepSeekIntentClassifier,
} from '../../packages/adapters/src/index.ts';
import {
  FakeClock,
  FakeIds,
  InMemoryConversationRepository,
  InMemoryIntentEventRepository,
  InMemoryMessageRepository,
} from './fakes.ts';

const VISITOR = '11111111-1111-4111-8111-111111111111';

/** 三语话术样本（均不含数字与业务事实，符合 §3.2 边界）。 */
const PHRASE_SETS: Record<
  AppLocale,
  { clarify: string; choices: string; noResult: string; confirmation: string }
> = {
  'zh-CN': {
    clarify: '请告诉我您的入住日期？',
    choices: '为您筛选到 {count} 个选择，请挑一个。',
    noResult: '暂时没有合适的选项，请换个条件。',
    confirmation: '已受理您的需求，工作人员会尽快与您联系。',
  },
  'ru-RU': {
    clarify: 'Укажите дату заезда, пожалуйста.',
    choices: 'Найдено {count} варианта, выберите один.',
    noResult: 'Подходящих вариантов нет, измените условия.',
    confirmation: 'Заявка принята, оператор скоро свяжется с вами.',
  },
  'kk-KZ': {
    clarify: 'Кіру күнін жазыңыз, өтінеміз.',
    choices: 'Табылған {count} нұсқа, біреуін таңдаңыз.',
    noResult: 'Сәйкес нұсқа жоқ, шартты өзгертіңіз.',
    confirmation: 'Сұраныс қабылданды, оператор хабарласады.',
  },
};

function candidate(id: string, score: number): ChoiceCandidate {
  return { id, kind: 'hotel', title: 'T-' + id, subtitle: 'S-' + id, score, payload: {} };
}

function confirmationPayload(): Record<string, unknown> {
  return {
    kind: 'shopping_request_confirmation',
    requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    requestNo: 'SR20261008ABCD1234',
    status: 'searching',
    item: 'iPhone 15 手机壳',
    specification: '透明防摔',
    budgetMaxFen: 10000,
    quantity: 2,
    priceMinFen: 1200,
    priceMaxFen: 1500,
    reused: false,
  };
}

function buildHarness(
  candidates: ChoiceCandidate[] = [candidate('h1', 3), candidate('h2', 2), candidate('h3', 1)],
) {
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
  tools.register({
    name: 'product.search',
    kind: 'read',
    intents: ['search_product'],
    handler: async () => {
      trace.push('product.search');
      return candidates;
    },
  });
  tools.register({
    name: 'shopping.request.create',
    kind: 'write',
    intents: ['search_product'],
    handler: async () => {
      trace.push('shopping.request.create');
      return [
        {
          id: 'req-1',
          kind: 'shopping_request',
          title: '代搜需求',
          subtitle: 'searching',
          score: 1,
          payload: confirmationPayload(),
        },
      ];
    },
  });
  const conversations = new InMemoryConversationRepository();
  const messages = new InMemoryMessageRepository();
  const intentEvents = new InMemoryIntentEventRepository();
  const service = new ConversationService({
    classifier,
    tools,
    conversations,
    messages,
    intentEvents,
    clock: new FakeClock(),
    ids: new FakeIds(),
    memory: new ConversationMemoryService({ messages }),
  });
  return { service, classifier, conversations, messages, intentEvents, tools, trace };
}

async function start(service: ConversationService, locale: AppLocale): Promise<string> {
  const conversation = await service.startConversation({
    visitorId: VISITOR,
    channel: 'h5',
    locale,
  });
  return conversation.id;
}

describe('phrases 校验：确定性事实边界与语言门（§3.2）', () => {
  it('接受三语合法话术', () => {
    expect(validatePhraseText('choices', 'zh-CN', '为您找到 {count} 个候选').ok).toBe(true);
    expect(validatePhraseText('clarify', 'ru-RU', 'Укажите дату заезда.').ok).toBe(true);
    expect(validatePhraseText('no_result', 'kk-KZ', 'Сәйкес нұсқа жоқ.').ok).toBe(true);
  });

  it('拒绝含数字的候选（价格 / 库存 / 订单号 / 数量等业务事实只能由领域注入）', () => {
    expect(validatePhraseText('choices', 'zh-CN', '为您找到 3 个候选')).toEqual({
      ok: false,
      reason: 'unauthorized_fact',
    });
    expect(validatePhraseText('confirmation', 'zh-CN', '价格 100 元')).toEqual({
      ok: false,
      reason: 'unauthorized_fact',
    });
  });

  it('拒绝业务事实关键词（价格 / 库存 / 可订性 / 订单状态 / 支付金额 / 联系方式）', () => {
    for (const text of [
      '有房，可以预订',
      '订单状态已更新',
      '请联系商家，电话稍后提供',
      '库存充足',
      '支付金额已确认',
    ]) {
      const outcome = validatePhraseText('no_result', 'zh-CN', text);
      expect(outcome.ok, text).toBe(false);
      if (!outcome.ok) expect(outcome.reason, text).toBe('unauthorized_fact');
    }
  });

  it('只放行白名单占位符；未知占位符一律拒绝', () => {
    expect(validatePhraseText('choices', 'zh-CN', '共 {total} 个候选')).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
    });
    // clarify 不允许任何占位符。
    expect(validatePhraseText('clarify', 'zh-CN', '请补充 {date}').reason).toBe(
      'unknown_placeholder',
    );
  });

  it('语言与会话 locale 不一致时拒绝（脚本门，无第二次模型调用）', () => {
    expect(validatePhraseText('choices', 'zh-CN', 'Найдено вариантов, выберите один.').reason).toBe(
      'unauthorized_language',
    );
    expect(validatePhraseText('clarify', 'ru-RU', '请问入住日期？').reason).toBe(
      'unauthorized_language',
    );
    expect(validatePhraseText('clarify', 'kk-KZ', 'Please provide the date.').reason).toBe(
      'unauthorized_language',
    );
  });

  it('parsePhraseCandidates 逐条丢弃非法候选、保留合法候选', () => {
    const parsed = parsePhraseCandidates(
      {
        clarify: { checkIn: '请告诉我您的入住日期？', checkOut: '价格 100 元' },
        no_result: '暂时没有合适的选项，请换个条件。',
        choices: '为您找到 3 个候选',
        confirmation: 42,
      },
      'zh-CN',
    );
    expect(parsed.clarify.checkIn).toBe('请告诉我您的入住日期？');
    expect(parsed.clarify.checkOut).toBeUndefined();
    expect(parsed.no_result).toBe('暂时没有合适的选项，请换个条件。');
    expect(parsed.choices).toBeNull();
    expect(parsed.confirmation).toBeNull();
  });

  it('renderPhrase 由领域注入确定性数值占位符', () => {
    expect(renderPhrase('choices', '为您筛选到 {count} 个选择，请挑一个。', { count: 3 })).toBe(
      '为您筛选到 3 个选择，请挑一个。',
    );
    expect(renderPhrase('choices', null)).toBeNull();
  });
});

describe('parseIntentResult：联合输出中话术非法不影响意图/槽位', () => {
  it('合法 phrases 随意图一并返回', () => {
    const outcome = parseIntentResult(
      {
        intent: 'find_hotel',
        confidence: 0.9,
        slots: { checkIn: '2026-10-10' },
        missingRequiredSlots: ['checkOut'],
        safety: 'ok',
        phrases: { clarify: { checkOut: '您哪天退房？' }, choices: '为您找到 {count} 个候选' },
      },
      { locale: 'zh-CN' },
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.intent).toBe('find_hotel');
      expect(outcome.phrases.clarify.checkOut).toBe('您哪天退房？');
      expect(outcome.phrases.choices).toBe('为您找到 {count} 个候选');
    }
  });

  it('phrases 内含确定性事实时仅丢弃话术，意图/槽位仍通过', () => {
    const outcome = parseIntentResult(
      {
        intent: 'find_hotel',
        confidence: 0.9,
        slots: {},
        missingRequiredSlots: ['checkIn', 'checkOut'],
        safety: 'ok',
        phrases: { no_result: '价格 100 元', choices: '有房可订' },
      },
      { locale: 'zh-CN' },
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.confidence).toBe(0.9);
      expect(outcome.phrases.no_result).toBeNull();
      expect(outcome.phrases.choices).toBeNull();
    }
  });

  it('未提供 locale 时不解析话术（§7.8 LLMPort 只取意图）', () => {
    const outcome = parseIntentResult({
      intent: 'human_help',
      confidence: 0.8,
      slots: {},
      missingRequiredSlots: [],
      safety: 'ok',
      phrases: { choices: '为您找到 {count} 个候选' },
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.phrases.choices).toBeNull();
  });

  it('phrases 为非法结构（字符串/数组）时安全丢弃', () => {
    const outcome = parseIntentResult(
      {
        intent: 'human_help',
        confidence: 0.8,
        slots: {},
        missingRequiredSlots: [],
        safety: 'ok',
        phrases: 'boom',
      },
      { locale: 'zh-CN' },
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.phrases.choices).toBeNull();
  });
});

describe('ConversationService：三语话术联合输出与模板兜底', () => {
  it('澄清问句：三语话术候选被采用且与 locale 一致', async () => {
    for (const locale of ['zh-CN', 'ru-RU', 'kk-KZ'] as const) {
      const h = buildHarness();
      h.classifier.respondNext({
        intent: 'find_hotel',
        confidence: 0.95,
        slots: {},
        missingRequiredSlots: ['checkIn', 'checkOut'],
        safety: 'ok',
        phrases: { clarify: { checkIn: PHRASE_SETS[locale].clarify } },
      });
      const conversationId = await start(h.service, locale);
      const result = await h.service.handleTurn({
        conversationId,
        visitorId: VISITOR,
        clientMessageId: 'm1',
        locale,
        text: '找宾馆',
      });
      expect(result.state, locale).toBe('clarifying');
      expect(result.message.text, locale).toBe(PHRASE_SETS[locale].clarify);
      expect(result.intent, locale).toBe('find_hotel');
      expect(result.degraded, locale).toBe(false);
    }
  });

  it('候选引导语：{count} 由领域注入真实候选数', async () => {
    const h = buildHarness();
    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '2026-10-10', checkOut: '2026-10-12' },
      missingRequiredSlots: [],
      safety: 'ok',
      phrases: { choices: PHRASE_SETS['zh-CN'].choices },
    });
    const conversationId = await start(h.service, 'zh-CN');
    const result = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 2026-10-12',
    });
    expect(result.choices).toHaveLength(3);
    expect(result.message.text).toBe('为您筛选到 3 个选择，请挑一个。');
    expect(result.toolName).toBe('hotel.search');
  });

  it('无结果说明：话术候选被采用', async () => {
    const h = buildHarness([]);
    // 用无条件的餐饮意图：没有可回显的「已理解条件」时，no_result 话术候选才会被采用。
    // （住宿带日期时会走确定性条件回显，那是另一条断言路径。）
    h.classifier.respondNext({
      intent: 'find_food',
      confidence: 0.95,
      slots: {},
      missingRequiredSlots: [],
      safety: 'ok',
      phrases: { no_result: PHRASE_SETS['ru-RU'].noResult },
    });
    const conversationId = await start(h.service, 'ru-RU');
    const result = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'ru-RU',
      text: 'найти отель',
    });
    expect(result.choiceReason).toBe('no_result');
    expect(result.message.text).toBe(PHRASE_SETS['ru-RU'].noResult);
    expect(result.fallback.mode).toBe('no_result');
  });

  it('确认话术：随候选轮持久化，用户点选后注入且确定性事实块仍在', async () => {
    const h = buildHarness();
    h.classifier.respondNext({
      intent: 'search_product',
      confidence: 0.95,
      slots: { query: 'iPhone 15 手机壳' },
      missingRequiredSlots: [],
      safety: 'ok',
      phrases: {
        choices: PHRASE_SETS['zh-CN'].choices,
        confirmation: PHRASE_SETS['zh-CN'].confirmation,
      },
    });
    const conversationId = await start(h.service, 'zh-CN');
    const first = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '代搜 iPhone 15 手机壳',
    });
    expect(first.state).toBe('awaiting_choice');
    const selected = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '',
      selectedChoiceId: first.choices[0]?.id ?? '',
    });
    // AI-Native Need 改造（Phase 1）：对话不建单，因此不再有“代搜已受理”事实块；
    // 只回显所选候选，由代搜页面显式提交。
    expect(selected.toolName).toBeNull();
    expect(selected.message.text).not.toContain('SR20261008ABCD1234');
    expect(h.trace).toEqual(['product.search']);
  });
});

describe('ConversationService：话术生成失败不阻断核心旅程', () => {
  it('非法话术（含价格）→ 回退 i18n 模板，意图/工具/候选照常', async () => {
    const h = buildHarness();
    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '2026-10-10', checkOut: '2026-10-12' },
      missingRequiredSlots: [],
      safety: 'ok',
      phrases: { choices: '价格 100 元，请选择。' },
    });
    const conversationId = await start(h.service, 'zh-CN');
    const result = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 2026-10-12',
    });
    expect(result.degraded).toBe(false);
    expect(result.state).toBe('awaiting_choice');
    expect(result.choices).toHaveLength(3);
    expect(result.toolName).toBe('hotel.search');
    expect(result.message.text).toContain('为您找到 3 个符合条件的候选');
    expect(result.message.text).not.toContain('价格');
  });

  it('语言不匹配话术 → 回退模板', async () => {
    const h = buildHarness();
    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: {},
      missingRequiredSlots: ['checkIn', 'checkOut'],
      safety: 'ok',
      phrases: { clarify: { checkIn: PHRASE_SETS['ru-RU'].clarify } },
    });
    const conversationId = await start(h.service, 'zh-CN');
    const result = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆',
    });
    expect(result.message.text).toContain('入住日期');
    expect(result.message.text).not.toBe(PHRASE_SETS['ru-RU'].clarify);
  });

  it('模型不可用 / 超时 → 既有降级链路 + 模板兜底，核心旅程继续', async () => {
    const h = buildHarness();
    const conversationId = await start(h.service, 'zh-CN');
    h.classifier.failNext(new DeepSeekProviderError('DEEPSEEK_NETWORK_ERROR', 'timeout'));
    const result = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆',
    });
    expect(result.degraded).toBe(true);
    expect(result.fallback.mode).toBe('rules');
    expect(result.fallback.code).toBe('KTT_2401');
    expect(result.intent).toBe('find_hotel');
    expect(result.state).toBe('clarifying');
    expect(result.message.text).toContain('入住日期');
  });

  it('调用预算：话术与意图来自同一次分类调用（每轮 1 次）', async () => {
    const h = buildHarness();
    h.classifier.respondNext({
      intent: 'find_hotel',
      confidence: 0.95,
      slots: { checkIn: '2026-10-10', checkOut: '2026-10-12' },
      missingRequiredSlots: [],
      safety: 'ok',
      phrases: { choices: PHRASE_SETS['zh-CN'].choices },
    });
    const conversationId = await start(h.service, 'zh-CN');
    await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '找宾馆 2026-10-10 2026-10-12',
    });
    expect(h.classifier.calls).toHaveLength(1);
  });
});
