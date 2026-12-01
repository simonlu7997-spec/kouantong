/**
 * tests/conversation/shopping-confirmation —— 代搜「对话内确认」（甲方方案 B；ARCH_SPEC §4.4 / §7.3）。
 *
 * 覆盖：
 *  - 槽位集齐 → 只读检索 → 用户明确选择 → 白名单写工具落成代搜需求，并渲染结构化确认（写入 assistantMessage.text）；
 *  - 会话内幂等：同一会话同一需求不重复建单；
 *  - 未集齐槽位仍走澄清，绝不建单；
 *  - 白名单约束：写工具仅在 awaiting_choice + 明确选择时可执行，且不得经只读入口调用；
 *  - 三语（zh-CN / ru-RU / kk-KZ）键集合一致且渲染含需求摘要 / 报价区间 / 预计联系时间。
 *
 * 全部离线：分类器为 stub，工具与仓储为内存替身；不触达外网或数据库。
 */
import { describe, expect, it } from 'vitest';
import {
  checkLocaleParity,
  localeBundles,
  SUPPORTED_LOCALES,
} from '../../packages/i18n/src/index.ts';
import {
  ConversationMemoryService,
  ConversationService,
  ConversationToolRegistry,
  renderShoppingConfirmation,
  shoppingConfirmationFromPayload,
  type ChoiceCandidate,
  type ShoppingConfirmationInput,
} from '../../packages/domain-conversation/src/index.ts';
import {
  ShoppingRequestService,
  type ShoppingRequestCreateInput,
  type ShoppingRequestRecord,
  type ShoppingRequestStatus,
} from '../../packages/domain-shopping/src/index.ts';
import { StubDeepSeekIntentClassifier } from '../../packages/adapters/src/index.ts';
import {
  FakeClock,
  FakeIds,
  InMemoryConversationRepository,
  InMemoryIntentEventRepository,
  InMemoryMessageRepository,
} from './fakes.ts';

const VISITOR = '11111111-1111-4111-8111-111111111111';

function confirmationPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
    ...overrides,
  };
}

function buildHarness() {
  const classifier = new StubDeepSeekIntentClassifier();
  const trace: string[] = [];
  const writeInputs: Array<{ selectedChoiceId?: string; slots: Record<string, unknown> }> = [];
  const tools = new ConversationToolRegistry();
  let writePayload: Record<string, unknown> = confirmationPayload();

  tools.register({
    name: 'product.search',
    kind: 'read',
    intents: ['search_product'],
    handler: async (turn): Promise<ChoiceCandidate[]> => {
      trace.push('product.search:' + String(turn.locale));
      return [
        {
          id: 'prod-1',
          kind: 'product',
          title: 'iPhone 15 手机壳 透明防摔',
          subtitle: '1688',
          score: 900,
          payload: { productId: 'prod-1', minPriceFen: 1200, maxPriceFen: 1500, title: 'iPhone 15 手机壳 透明防摔' },
        },
      ];
    },
  });

  tools.register({
    name: 'shopping.request.create',
    kind: 'write',
    intents: ['search_product'],
    handler: async (turn): Promise<ChoiceCandidate[]> => {
      trace.push('shopping.request.create');
      writeInputs.push({
        ...(typeof turn.selectedChoice?.id === 'string' ? { selectedChoiceId: turn.selectedChoice.id } : {}),
        slots: { ...turn.slots },
      });
      return [
        {
          id: String(writePayload.requestId),
          kind: 'shopping_request',
          title: '代搜需求 ' + String(writePayload.requestNo),
          subtitle: String(writePayload.status),
          score: 1,
          payload: writePayload,
        },
      ];
    },
  });

  const service = new ConversationService({
    classifier,
    tools,
    conversations: new InMemoryConversationRepository(),
    messages: new InMemoryMessageRepository(),
    intentEvents: new InMemoryIntentEventRepository(),
    clock: new FakeClock(),
    ids: new FakeIds(),
    memory: new ConversationMemoryService({ messages: new InMemoryMessageRepository() }),
    contactWindowMinutes: 120,
  });

  return {
    service,
    classifier,
    tools,
    trace,
    writeInputs,
    setWritePayload: (payload: Record<string, unknown>) => {
      writePayload = payload;
    },
  };
}

async function start(service: ConversationService): Promise<string> {
  const conversation = await service.startConversation({ visitorId: VISITOR, channel: 'h5', locale: 'zh-CN' });
  return conversation.id;
}

describe('代搜对话内确认（写工具落成需求）', () => {
  it('槽位集齐 → 3 选 1 → 明确选择 → 仅在会话内确认（不建单）', async () => {
    const h = buildHarness();
    h.classifier.respondNext({
      intent: 'search_product',
      confidence: 0.94,
      slots: { query: 'iPhone 15 手机壳', specifications: '透明防摔', budgetMaxFen: 10000, quantity: 2 },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    const first = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '代搜 iPhone 15 手机壳 透明防摔 预算100元 2个',
    });
    expect(first.intent).toBe('search_product');
    expect(first.state).toBe('awaiting_choice');
    expect(first.choices).toHaveLength(1);
    expect(h.trace).toEqual(['product.search:zh-CN']);

    // AI-Native Need：对话产出草稿 + 安全 handoff，但不产生任何业务写入。
    expect(first.need?.kind).toBe('purchase');
    expect(first.handoff?.path).toBe('/shop');
    // 只检查 handoff 的键名（不能对 JSON 全文做正则：商品名 "iPhone" 会误命中 phone）。
    expect(Object.keys((first.handoff as { query?: Record<string, string> }).query ?? {})).toEqual(['query']);

    const chosen = first.choices[0];
    expect(chosen).toBeDefined();
    const selected = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '',
      selectedChoiceId: chosen?.id ?? '',
    });

    expect(selected.state).toBe('completed');
    // AI-Native Need 改造（Phase 1）：对话层不再执行代搜写工具。
    expect(selected.toolName).toBeNull();
    expect(h.trace).toEqual(['product.search:zh-CN']);
    expect(h.writeInputs).toHaveLength(0);

    const text = selected.message.text;
    // 只回显用户选择的候选；建单必须由代搜页面显式提交。
    expect(text).toContain('iPhone 15 手机壳');
    expect(text).not.toContain('代搜需求已受理');
    expect(selected.message.structured.kind).toBe('selection_confirmed');
  });

  it('真实模型形状（数组 attributes + 自造槽位名）不再降级，且槽位完成规范化', async () => {
    const h = buildHarness();
    // 真实 DeepSeek（temperature=0, json_object）对该代搜句子的原始输出。
    h.classifier.respondNext({
      intent: 'search_product',
      confidence: 0.95,
      slots: {
        product: 'iPhone 15 手机壳',
        attributes: ['透明', '防摔'],
        budget: '100元以内',
        quantity: 2,
      },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    const result = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm-real-shape',
      locale: 'zh-CN',
      text: '帮我买个iPhone 15的手机壳，透明防摔的，预算100元以内，要2个',
    });

    expect(result.degraded).toBe(false);
    expect(result.intent).toBe('search_product');
    expect(result.state).toBe('awaiting_choice');
    expect(result.slots.query).toBe('iPhone 15 手机壳');
    expect(result.slots.specifications).toBe('透明、防摔');
    expect(result.slots.quantity).toBe(2);
    expect(h.trace).toEqual(['product.search:zh-CN']);
  });

  it('商品池无候选报价时也只在会话内确认，不建单', async () => {
    const h = buildHarness();
    h.setWritePayload(confirmationPayload({ priceMinFen: null, priceMaxFen: null }));
    h.classifier.respondNext({
      intent: 'search_product',
      confidence: 0.9,
      slots: { query: '稀有配件' },
      missingRequiredSlots: [],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    const first = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '代搜稀有配件',
    });
    const selected = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm2',
      locale: 'zh-CN',
      text: '',
      selectedChoiceId: first.choices[0]?.id ?? '',
    });
    expect(selected.toolName).toBeNull();
    expect(h.writeInputs).toHaveLength(0);
    expect(selected.message.structured.kind).toBe('selection_confirmed');
  });

  it('槽位未集齐仍走澄清，不创建需求', async () => {
    const h = buildHarness();
    h.classifier.respondNext({
      intent: 'search_product',
      confidence: 0.9,
      slots: {},
      missingRequiredSlots: ['query'],
      safety: 'ok',
    });
    const conversationId = await start(h.service);
    const result = await h.service.handleTurn({
      conversationId,
      visitorId: VISITOR,
      clientMessageId: 'm1',
      locale: 'zh-CN',
      text: '帮我找点东西',
    });
    expect(result.state).toBe('clarifying');
    expect(result.missingSlots).toEqual(['query']);
    expect(h.trace).toEqual([]);
  });
});

describe('写工具白名单约束（Task 18）', () => {
  it('非 awaiting_choice 或缺明确选择时拒绝写工具', async () => {
    const h = buildHarness();
    const base = {
      intent: 'search_product' as const,
      slots: {},
      conversationId: 'conv-x',
      visitorId: VISITOR,
      locale: 'zh-CN' as const,
    };
    const wrongState = await h.tools
      .executeWrite({ conversationState: 'clarifying', selectedChoiceId: 'prod-1', tool: base })
      .catch((error: unknown) => error as { code?: string });
    expect((wrongState as { code?: string }).code).toBe('KTT_1002');

    const noSelection = await h.tools
      .executeWrite({ conversationState: 'awaiting_choice', selectedChoiceId: null, tool: base })
      .catch((error: unknown) => error as { code?: string });
    expect((noSelection as { code?: string }).code).toBe('KTT_1002');
  });

  it('写工具不得经只读入口执行', async () => {
    const h = buildHarness();
    const error = await h.tools
      .executeByName('shopping.request.create', {
        intent: 'search_product',
        slots: {},
        conversationId: 'conv-x',
        visitorId: VISITOR,
        locale: 'zh-CN',
      })
      .catch((thrown: unknown) => thrown as { code?: string });
    expect((error as { code?: string }).code).toBe('KTT_1002');
  });
});

describe('会话内幂等：同一会话同一需求不重复建单', () => {
  it('重复调用 createRequestFromConversation 只落一条需求并复用', async () => {
    const created: ShoppingRequestRecord[] = [];
    let seq = 0;
    const requests = {
      async create(input: ShoppingRequestCreateInput): Promise<ShoppingRequestRecord> {
        seq += 1;
        const record: ShoppingRequestRecord = {
          id: 'req-' + String(seq),
          requestNo: input.requestNo,
          visitorId: input.visitorId,
          conversationId: input.conversationId,
          locale: input.locale,
          originalText: input.originalText,
          normalizedZh: input.normalizedZh,
          specifications: input.specifications,
          budgetMinFen: input.budgetMinFen,
          budgetMaxFen: input.budgetMaxFen,
          neededBy: input.neededBy,
          status: input.status as ShoppingRequestStatus,
          createdAt: new Date('2026-10-08T10:00:00.000Z'),
          updatedAt: new Date('2026-10-08T10:00:00.000Z'),
        };
        created.push(record);
        return record;
      },
      async findById(id: string): Promise<ShoppingRequestRecord | null> {
        return created.find((record) => record.id === id) ?? null;
      },
      async findByConversationId(conversationId: string): Promise<ShoppingRequestRecord | null> {
        return created.find((record) => record.conversationId === conversationId) ?? null;
      },
      async listByVisitor() {
        return { items: created, nextCursor: null };
      },
      async updateStatus() {
        return null;
      },
    };

    const service = new ShoppingRequestService({
      requests,
      // P2-15：createRequest 会校验会话归属，替身需提供 findById。
      conversations: {
        async findById(id: string) {
          return id === 'conv-idem-1' ? { visitorId: VISITOR } : null;
        },
      },
      clock: new FakeClock(),
      ids: new FakeIds(),
    });

    const command = {
      visitorId: VISITOR,
      locale: 'zh-CN' as const,
      originalText: 'iPhone 15 手机壳',
      conversationId: 'conv-idem-1',
      budgetMaxFen: 10000,
    };
    const first = await service.createRequestFromConversation(command);
    const second = await service.createRequestFromConversation(command);

    expect(created).toHaveLength(1);
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(second.request.id).toBe(first.request.id);
    // 既有契约状态：需求落成后为 searching（= 待商家报价）。
    expect(first.request.status).toBe('searching');
  });
});

describe('三语结构化确认文案', () => {
  const input: ShoppingConfirmationInput = {
    requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    requestNo: 'SR20261008ABCD1234',
    status: 'searching',
    item: 'iPhone 15 手机壳',
    specification: '透明防摔',
    budgetMaxFen: 10000,
    quantity: 2,
    priceMinFen: 1200,
    priceMaxFen: 1500,
    contactWindowMinutes: 120,
    reused: false,
  };

  it('三语键集合一致，且三类信息齐全', () => {
    expect(checkLocaleParity().ok).toBe(true);
    const requiredKeys = [
      'confirm.title',
      'confirm.summaryTitle',
      'confirm.item',
      'confirm.spec',
      'confirm.budget',
      'confirm.quantity',
      'confirm.priceRangeTitle',
      'confirm.priceRangeValue',
      'confirm.priceRangePending',
      'confirm.contactTitle',
      'confirm.contactWithin',
      'confirm.status.searching',
      'confirm.viewStatus',
    ];
    for (const locale of SUPPORTED_LOCALES) {
      const bundle = localeBundles[locale];
      for (const key of requiredKeys) {
        expect(bundle[key], locale + ' 缺少 ' + key).toBeTruthy();
      }
      const rendered = renderShoppingConfirmation(locale, input);
      const lines = rendered.text.split('\n');
      // 多行结构化确认：标题 + 需求摘要 + 报价区间 + 预计联系时间 + 编号 + 状态。
      expect(lines.length, locale).toBeGreaterThanOrEqual(9);
      expect(rendered.text, locale).toContain('iPhone 15 手机壳');
      expect(rendered.text, locale).toContain('12.00');
      expect(rendered.text, locale).toContain('15.00');
      // 预计联系时间按小时渲染（120 分钟 → 2 小时；三语模板各自命中）。
      expect(rendered.text, locale).toContain(
        String(localeBundles[locale]['confirm.contactWithin']).replace('{hours}', '2'),
      );
      expect(rendered.text, locale).toContain('SR20261008ABCD1234');
      expect(rendered.structured.kind, locale).toBe('shopping_request_confirmation');
    }
  });

  it('三语在无候选报价时均显示待报价占位', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const rendered = renderShoppingConfirmation(locale, { ...input, priceMinFen: null, priceMaxFen: null });
      expect(rendered.text, locale).toContain(localeBundles[locale]['confirm.priceRangePending'] as string);
      expect(rendered.structured.pricePending, locale).toBe(true);
    }
  });

  it('shoppingConfirmationFromPayload 只在 kind 匹配时解析', () => {
    expect(shoppingConfirmationFromPayload(confirmationPayload())?.requestNo).toBe('SR20261008ABCD1234');
    expect(shoppingConfirmationFromPayload({ kind: 'other' })).toBeNull();
  });
});
