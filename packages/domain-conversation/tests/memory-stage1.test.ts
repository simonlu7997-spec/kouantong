/**
 * 任务 28 / Memory Gate 1 —— 同意门控、白名单注入、150ms 超时降级与价格带软排序。
 *
 * 全部离线：仓储以内存替身满足 Port，不触达数据库/外网；分类器为固定桩。
 * 覆盖：同意有效 / 未同意 / 已撤回 / 读取超时 / 排序集合不变 / 价格带影响顺序 / 三语 fixture。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ConversationMemoryGate,
  ConversationMemoryService,
  ConversationService,
  ConversationToolRegistry,
  MEMORY_READ_TIMEOUT_MS,
  MEMORY_SUMMARY_LIMIT,
  assertMemorySectionHasNoTransactionFacts,
  assertSameCandidateMultiset,
  buildMemoryPromptSection,
  effectivePriceBand,
  hasActiveProfileConsent,
  injectMemory,
  mergeSlotsWithPriority,
  pickWhitelistedPreferences,
  selectSummaries,
  type ChoiceCandidate,
  type ClassifierInput,
  type ConversationMessageCreateInput,
  type ConversationMessageRecord,
  type ConversationRecord,
  type ConversationRepositoryPort,
  type ConversationUpdateInput,
  type IdGeneratorPort,
  type IntentClassifierPort,
  type IntentEventCreateInput,
  type IntentEventRepositoryPort,
  type MemoryContext,
  type MemoryProfile,
  type MemorySummary,
  type VisitorConsentRecord,
} from '../src/index.ts';

const VISITOR = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-10-13T00:00:00.000Z');

// ── 内存替身（满足结构化 Port，不依赖 @ktt/db）────────────────────────────────

class FakeVisitors {
  constructor(private readonly record: VisitorConsentRecord | null) {}
  async findById(_id: string): Promise<VisitorConsentRecord | null> {
    return this.record;
  }
}

class FakeProfiles {
  constructor(
    private readonly profile: MemoryProfile | null,
    private readonly delayMs = 0,
  ) {}
  async get(_visitorId: string): Promise<MemoryProfile | null> {
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (!this.profile) return null;
    // L1 注入侧 TTL 需要 updatedAt；未显式指定的夹具默认视为“刚更新”，
    // 过期场景由 memory-ttl.test.ts 的 applyProfileTtl 单测覆盖。
    return { updatedAt: new Date(), ...this.profile };
  }
}

class NeverProfiles {
  async get(_visitorId: string): Promise<MemoryProfile | null> {
    return new Promise<MemoryProfile | null>(() => {});
  }
}

class FakeSummaries {
  constructor(
    private readonly summaries: MemorySummary[],
    private readonly fail = false,
  ) {}
  async listActive(_input: {
    visitorId: string;
    intent?: string;
    locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
    limit: number;
    now: string;
  }): Promise<MemorySummary[]> {
    if (this.fail) throw new Error('summary_repo_unavailable');
    return this.summaries;
  }
}

class FakeClock {
  constructor(private current = NOW) {}
  now(): Date {
    return new Date(this.current.getTime());
  }
}

class FakeIds implements IdGeneratorPort {
  private counter = 0;
  next(): string {
    this.counter += 1;
    return '00000000-0000-4000-8000-' + String(this.counter).padStart(12, '0');
  }
}

class FakeConversations implements ConversationRepositoryPort {
  private readonly records = new Map<string, ConversationRecord>();
  private seq = 0;
  async create(input: {
    visitorId: string;
    channel: 'h5' | 'alipay_mini' | 'admin_assist';
    locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  }): Promise<ConversationRecord> {
    this.seq += 1;
    const record: ConversationRecord = {
      id: 'conv-' + String(this.seq),
      visitorId: input.visitorId,
      channel: input.channel,
      locale: input.locale,
      currentIntent: null,
      state: 'listening',
      slotValues: {},
      clarificationCount: 0,
      status: 'active',
      startedAt: NOW,
      endedAt: null,
      updatedAt: NOW,
    };
    this.records.set(record.id, record);
    return { ...record, slotValues: { ...record.slotValues } };
  }
  async findById(id: string): Promise<ConversationRecord | null> {
    const record = this.records.get(id);
    return record ? { ...record, slotValues: { ...record.slotValues } } : null;
  }
  async update(id: string, patch: ConversationUpdateInput): Promise<ConversationRecord> {
    const record = this.records.get(id);
    if (!record) throw new Error('conversation not found');
    if (patch.currentIntent !== undefined) record.currentIntent = patch.currentIntent;
    if (patch.state !== undefined) record.state = patch.state;
    if (patch.slotValues !== undefined) record.slotValues = { ...patch.slotValues };
    if (patch.clarificationCount !== undefined) record.clarificationCount = patch.clarificationCount;
    if (patch.status !== undefined) record.status = patch.status;
    if (patch.endedAt !== undefined) record.endedAt = patch.endedAt;
    return { ...record, slotValues: { ...record.slotValues } };
  }
}

class FakeMessages {
  private seq = 0;
  readonly records: ConversationMessageRecord[] = [];
  async create(input: ConversationMessageCreateInput): Promise<ConversationMessageRecord> {
    this.seq += 1;
    const record: ConversationMessageRecord = {
      id: 'msg-' + String(this.seq),
      conversationId: input.conversationId,
      role: input.role,
      locale: input.locale,
      contentText: input.contentText,
      structuredContent: input.structuredContent ?? {},
      modelName: input.modelName ?? null,
      confidence: input.confidence ?? null,
      createdAt: new Date(NOW.getTime() + this.seq),
    };
    this.records.push(record);
    return { ...record };
  }
  async listByConversation(input: {
    conversationId: string;
    limit: number;
    before?: Date;
  }): Promise<ConversationMessageRecord[]> {
    const matching = this.records.filter(
      (record) =>
        record.conversationId === input.conversationId &&
        (input.before === undefined || record.createdAt.getTime() < input.before.getTime()),
    );
    return matching.slice(-input.limit).map((record) => ({ ...record }));
  }

  async findByClientMessageId(input: {
    conversationId: string;
    clientMessageId: string;
  }): Promise<ConversationMessageRecord | null> {
    const found = this.records.find(
      (record) =>
        record.conversationId === input.conversationId &&
        record.role === 'user' &&
        record.structuredContent.clientMessageId === input.clientMessageId,
    );
    return found ? { ...found } : null;
  }
}

class FakeIntentEvents implements IntentEventRepositoryPort {
  async create(input: IntentEventCreateInput) {
    return { id: 'evt-1', createdAt: NOW, ...input };
  }
}

class FixedClassifier implements IntentClassifierPort {
  readonly calls: ClassifierInput[] = [];
  constructor(private readonly result: unknown) {}
  async classify(input: ClassifierInput): Promise<unknown> {
    this.calls.push(input);
    return this.result;
  }
}

function candidate(id: string, score: number, priceBand: string): ChoiceCandidate {
  return {
    id,
    kind: 'hotel',
    title: 'T-' + id,
    subtitle: 'S-' + id,
    score,
    payload: { priceBand, priceMinFen: 100, priceMaxFen: 999 },
  };
}

/** 工具真实候选（故意打乱返回顺序，用于验证「基础排序」确实生效）。 */
const TOOL_CANDIDATES = [candidate('B', 2, 'mid'), candidate('C', 1, 'budget'), candidate('A', 3, 'premium')];

function buildService(memoryPort?: ConversationMemoryGate) {
  const conversations = new FakeConversations();
  const messages = new FakeMessages();
  const tools = new ConversationToolRegistry();
  tools.register({
    name: 'hotel.search',
    kind: 'read',
    intents: ['find_hotel'],
    handler: async () => TOOL_CANDIDATES.map((entry) => ({ ...entry, payload: { ...entry.payload } })),
  });
  const classifier = new FixedClassifier({
    intent: 'find_hotel',
    confidence: 0.95,
    // 与 FakeClock 的 NOW（2026-10-13）保持一致：住宿日期不得早于“今天”。
    slots: { checkIn: '2026-10-13', checkOut: '2026-10-15' },
    missingRequiredSlots: [],
    safety: 'ok',
  });
  const service = new ConversationService({
    classifier,
    tools,
    conversations,
    messages,
    intentEvents: new FakeIntentEvents(),
    clock: new FakeClock(),
    ids: new FakeIds(),
    memory: new ConversationMemoryService({ messages }),
    ...(memoryPort ? { memoryPort } : {}),
  });
  return { service, classifier };
}

async function turn(service: ConversationService, locale: 'zh-CN' | 'ru-RU' | 'kk-KZ' = 'zh-CN') {
  const conversation = await service.startConversation({ visitorId: VISITOR, channel: 'h5', locale });
  return service.handleTurn({
    conversationId: conversation.id,
    visitorId: VISITOR,
    clientMessageId: 'm1',
    locale,
    text: '找宾馆 2026-10-10 2026-10-12',
  });
}

function summary(id: string, text: string, expiresAt: string, intent: string | null = 'find_hotel'): MemorySummary {
  return { id, intent, locale: 'zh-CN', text, structured: {}, expiresAt };
}

// ── 三语 fixture ─────────────────────────────────────────────────────────────

interface FixtureCase {
  id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  profile: MemoryProfile | null;
  currentRequest: { slots: Record<string, string | number | boolean | null> };
  candidates: Array<{ id: string; score: number; priceBand: string }>;
  expectedBaseOrder: string[];
  expectedMemoryOrder: string[];
}

const fixture = JSON.parse(
  readFileSync(new URL('../../../tests/fixtures/memory-ranking-zh-ru-kk.json', import.meta.url), 'utf8'),
) as { cases: FixtureCase[] };

function toCandidates(entries: FixtureCase['candidates']): ChoiceCandidate[] {
  return entries.map((entry) => ({
    id: entry.id,
    kind: 'hotel',
    title: entry.id,
    subtitle: entry.id,
    score: entry.score,
    payload: { priceBand: entry.priceBand, priceMinFen: 100, priceMaxFen: 500 },
  }));
}

function gateWith(profile: MemoryProfile | null, summaries: MemorySummary[] = []): ConversationMemoryGate {
  return new ConversationMemoryGate({
    visitors: new FakeVisitors({ profileConsentAt: new Date('2026-01-01T00:00:00.000Z'), consentRevokedAt: null, preferredLocale: 'zh-CN' }),
    profiles: new FakeProfiles(profile),
    summaries: new FakeSummaries(summaries),
  });
}

// ── 同意门控 ─────────────────────────────────────────────────────────────────

describe('记忆门控：同意状态', () => {
  it('未同意（profile_consent_at 为空）时零命中', async () => {
    const gate = new ConversationMemoryGate({
      visitors: new FakeVisitors({ profileConsentAt: null, consentRevokedAt: null, preferredLocale: 'zh-CN' }),
      profiles: new FakeProfiles({ priceBand: 'mid' }),
      summaries: new FakeSummaries([summary('s1', '背景', '2099-01-01T00:00:00.000Z')]),
    });
    const context = await gate.loadContext({ visitorId: VISITOR, conversationId: 'c1', locale: 'zh-CN', summaryLimit: 2 });
    expect(context).toEqual({ consentActive: false, profile: null, summaries: [] });
  });

  it('撤回晚于同意时零命中（撤回严格优先）', async () => {
    const gate = new ConversationMemoryGate({
      visitors: new FakeVisitors({
        profileConsentAt: new Date('2026-01-01T00:00:00.000Z'),
        consentRevokedAt: new Date('2026-02-01T00:00:00.000Z'),
        preferredLocale: 'ru-RU',
      }),
      profiles: new FakeProfiles({ priceBand: 'premium' }),
    });
    const context = await gate.loadContext({ visitorId: VISITOR, conversationId: 'c1', locale: 'ru-RU', summaryLimit: 2 });
    expect(context.consentActive).toBe(false);
    expect(context.profile).toBeNull();
    expect(context.summaries).toEqual([]);
  });

  it('撤回后重新同意（同意时间晚于撤回时间）可读', async () => {
    const gate = new ConversationMemoryGate({
      visitors: new FakeVisitors({
        profileConsentAt: new Date('2026-03-01T00:00:00.000Z'),
        consentRevokedAt: new Date('2026-02-01T00:00:00.000Z'),
        preferredLocale: 'kk-KZ',
      }),
      profiles: new FakeProfiles({ priceBand: 'budget', routeText: 'Қорғас-Алматы' }),
    });
    const context = await gate.loadContext({ visitorId: VISITOR, conversationId: 'c1', locale: 'kk-KZ', summaryLimit: 2 });
    expect(context.consentActive).toBe(true);
    expect(context.profile?.priceBand).toBe('budget');
    expect(context.profile?.preferredLocale).toBe('kk-KZ');
  });

  it('未知访客零命中；hasActiveProfileConsent 逐条校验', async () => {
    const gate = new ConversationMemoryGate({
      visitors: new FakeVisitors(null),
      profiles: new FakeProfiles({ priceBand: 'mid' }),
    });
    expect((await gate.loadContext({ visitorId: 'x', conversationId: 'c1', locale: 'zh-CN', summaryLimit: 2 })).consentActive).toBe(false);
    expect(hasActiveProfileConsent({ profileConsentAt: null, consentRevokedAt: null })).toBe(false);
    expect(hasActiveProfileConsent({ profileConsentAt: NOW, consentRevokedAt: null })).toBe(true);
    expect(hasActiveProfileConsent({ profileConsentAt: NOW, consentRevokedAt: NOW })).toBe(false);
  });
});

describe('L2 摘要：阶段 1 安全返回空集合', () => {
  it('未装配摘要仓储时 summaries 恒为 []，不报错', async () => {
    const gate = new ConversationMemoryGate({
      visitors: new FakeVisitors({ profileConsentAt: NOW, consentRevokedAt: null }),
      profiles: new FakeProfiles({ priceBand: 'mid' }),
    });
    const context = await gate.loadContext({ visitorId: VISITOR, conversationId: 'c1', locale: 'zh-CN', summaryLimit: 2 });
    expect(context.consentActive).toBe(true);
    expect(context.summaries).toEqual([]);
  });

  it('摘要仓储缺表/异常时读取整体降级为无记忆，不阻断对话', async () => {
    const gate = new ConversationMemoryGate({
      visitors: new FakeVisitors({ profileConsentAt: NOW, consentRevokedAt: null }),
      profiles: new FakeProfiles({ priceBand: 'mid' }),
      summaries: new FakeSummaries([], true),
    });
    const context = await gate.loadContext({ visitorId: VISITOR, conversationId: 'c1', locale: 'zh-CN', summaryLimit: 2 });
    expect(context).toEqual({ consentActive: false, profile: null, summaries: [] });
  });

  it('摘要按 summaryLimit=2 截断', async () => {
    const gate = new ConversationMemoryGate({
      visitors: new FakeVisitors({ profileConsentAt: NOW, consentRevokedAt: null }),
      profiles: new FakeProfiles(null),
      summaries: new FakeSummaries([
        summary('s1', 'a', '2099-01-01T00:00:00.000Z'),
        summary('s2', 'b', '2099-01-01T00:00:00.000Z'),
        summary('s3', 'c', '2099-01-01T00:00:00.000Z'),
      ]),
    });
    const context = await gate.loadContext({ visitorId: VISITOR, conversationId: 'c1', locale: 'zh-CN', summaryLimit: 2 });
    expect(context.summaries).toHaveLength(2);
  });
});

describe('150ms 超时降级', () => {
  it('默认超时常量为 150ms', () => {
    expect(MEMORY_READ_TIMEOUT_MS).toBe(150);
  });

  it('画像读取超时 → 完整降级（等价无记忆），不抛错', async () => {
    const gate = new ConversationMemoryGate({
      visitors: new FakeVisitors({ profileConsentAt: NOW, consentRevokedAt: null, preferredLocale: 'zh-CN' }),
      profiles: new NeverProfiles(),
      timeoutMs: 20,
    });
    const context = await gate.loadContext({ visitorId: VISITOR, conversationId: 'c1', locale: 'zh-CN', summaryLimit: 2 });
    expect(context).toEqual({ consentActive: false, profile: null, summaries: [] });
  });

  it('慢读取（> 超时）同样降级为无记忆', async () => {
    const gate = new ConversationMemoryGate({
      visitors: new FakeVisitors({ profileConsentAt: NOW, consentRevokedAt: null }),
      profiles: new FakeProfiles({ priceBand: 'mid' }, 80),
      timeoutMs: 20,
    });
    const context = await gate.loadContext({ visitorId: VISITOR, conversationId: 'c1', locale: 'zh-CN', summaryLimit: 2 });
    expect(context.consentActive).toBe(false);
    expect(context.profile).toBeNull();
  });
});

// ── 排序：只能重排真实候选 ────────────────────────────────────────────────────

describe('价格带软排序', () => {
  it('价格带命中直接改变排序，但不改变候选集合', async () => {
    const gate = gateWith({ priceBand: 'mid' });
    const ranked = await gate.rankCandidates({
      candidates: [candidate('A', 3, 'premium'), candidate('B', 2, 'mid'), candidate('C', 1, 'budget')],
      profile: { priceBand: 'mid' },
      currentRequest: { locale: 'zh-CN' },
    });
    expect(ranked.map((entry) => entry.id)).toEqual(['B', 'A', 'C']);
    expect([...ranked.map((entry) => entry.id)].sort()).toEqual(['A', 'B', 'C']);
  });

  it('记忆关闭（profile=null）恢复基础排序，且连续调用稳定', async () => {
    const gate = gateWith(null);
    const input = [candidate('B', 2, 'mid'), candidate('C', 1, 'budget'), candidate('A', 3, 'premium')];
    const first = await gate.rankCandidates({ candidates: input, profile: null, currentRequest: { locale: 'zh-CN' } });
    const second = await gate.rankCandidates({ candidates: input, profile: null, currentRequest: { locale: 'zh-CN' } });
    expect(first.map((entry) => entry.id)).toEqual(['A', 'B', 'C']);
    expect(second.map((entry) => entry.id)).toEqual(['A', 'B', 'C']);
  });

  it('不改写候选任何字段（含价格）', async () => {
    const gate = gateWith({ priceBand: 'mid' });
    const input = [candidate('A', 3, 'premium'), candidate('B', 2, 'mid')];
    const snapshot = JSON.parse(JSON.stringify(input)) as unknown;
    await gate.rankCandidates({ candidates: input, profile: { priceBand: 'mid' }, currentRequest: { locale: 'zh-CN' } });
    expect(JSON.parse(JSON.stringify(input))).toEqual(snapshot);
  });

  it('当前表达的价格带覆盖 L1 画像（当前表达 > L1）', () => {
    expect(effectivePriceBand({ priceBand: 'budget' }, { locale: 'zh-CN', slots: { priceBand: 'premium' } })).toBe('premium');
    expect(effectivePriceBand({ priceBand: 'budget' }, { locale: 'zh-CN', slots: {} })).toBe('budget');
    expect(effectivePriceBand(null, { locale: 'zh-CN' })).toBeNull();
  });

  it('多重集合断言在集合被改动时抛出', () => {
    expect(() => assertSameCandidateMultiset([{ id: 'A' }, { id: 'B' }], [{ id: 'A' }])).toThrow();
    expect(() => assertSameCandidateMultiset([{ id: 'A' }, { id: 'B' }], [{ id: 'B' }, { id: 'A' }])).not.toThrow();
  });
});

// ── 白名单注入与优先级 ───────────────────────────────────────────────────────

describe('白名单注入与优先级', () => {
  it('槽位优先级：当前表达 > L0', () => {
    expect(
      mergeSlotsWithPriority({ checkIn: '2026-10-20' }, { checkIn: '2026-10-10', guestCount: 2 }),
    ).toEqual({ checkIn: '2026-10-20', guestCount: 2 });
  });

  it('preferences 只保留白名单键，未知键被裁剪', () => {
    const picked = pickWhitelistedPreferences({
      schemaVersion: 1,
      hotel: { parkingRequired: true },
      secret: 'must-not-pass',
      phone: '13800000000',
    });
    expect(picked).toEqual({ schemaVersion: 1, hotel: { parkingRequired: true } });
  });

  it('L1/L2 只注入非事务提示，绝不携带交易关键字段', () => {
    const memory: MemoryContext = {
      consentActive: true,
      profile: { preferredLocale: 'ru-RU', vehicleType: 'refrigerated_truck', priceBand: 'mid', preferences: { hotel: { parkingRequired: true } } },
      summaries: [summary('s1', '上次找冷链停车宾馆未找到', '2099-01-01T00:00:00.000Z')],
    };
    const injection = injectMemory({
      memory,
      currentSlots: {},
      l0Slots: {},
      now: NOW,
    });
    expect(injection.section?.profile?.priceBand).toBe('mid');
    expect(injection.section?.summaries).toHaveLength(1);
    expect(injection.summaryCount).toBe(1);
    expect(injection.profile).toBe(memory.profile);
    // 记忆不参与槽位：任何交易关键槽位都不会被注入
    expect(injection.slots).toEqual({});
    expect(() => assertMemorySectionHasNoTransactionFacts(injection.section)).not.toThrow();
  });

  it('记忆关闭时不产生注入段与画像', () => {
    const injection = injectMemory({
      memory: { consentActive: false, profile: { priceBand: 'mid' }, summaries: [summary('s1', 'x', '2099-01-01T00:00:00.000Z')] },
      currentSlots: {},
      l0Slots: {},
    });
    expect(injection.section).toBeUndefined();
    expect(injection.profile).toBeNull();
    expect(injection.summaryCount).toBe(0);
  });

  it('注入段出现交易关键字段时断言失败', () => {
    expect(() =>
      assertMemorySectionHasNoTransactionFacts({
        profile: { priceBand: 'mid' },
        summaries: [{ intent: 'find_hotel', text: 'x' }],
        ...({ checkIn: '2026-10-10' } as unknown as Record<string, never>),
      }),
    ).toThrow();
  });

  it('L2 摘要最多 2 条且过期/空文本被剔除', () => {
    const summaries = [
      summary('s1', 'a', '2099-01-01T00:00:00.000Z'),
      summary('s2', 'b', '2099-01-01T00:00:00.000Z'),
      summary('s3', 'c', '2099-01-01T00:00:00.000Z'),
      summary('s4', 'expired', '2000-01-01T00:00:00.000Z'),
      summary('s5', '   ', '2099-01-01T00:00:00.000Z'),
    ];
    const selected = selectSummaries(summaries, NOW);
    expect(selected.map((entry) => entry.id)).toEqual(['s1', 's2']);
    expect(MEMORY_SUMMARY_LIMIT).toBe(2);
    const section = buildMemoryPromptSection(
      { consentActive: true, profile: null, summaries },
      NOW,
    );
    expect(section?.summaries).toHaveLength(2);
  });
});

// ── 三语 fixture ─────────────────────────────────────────────────────────────

describe('三语 fixture：价格带软排序不影响候选集合', () => {
  for (const testCase of fixture.cases) {
    it(testCase.id, async () => {
      const gate = gateWith(testCase.profile);
      // 记忆关闭：既无 L1 画像也无本轮价格带 → 纯确定性基线排序。
      const base = await gate.rankCandidates({
        candidates: toCandidates(testCase.candidates),
        profile: null,
        currentRequest: { locale: testCase.locale },
      });
      expect(base.map((entry) => entry.id)).toEqual(testCase.expectedBaseOrder);

      const withMemory = await gate.rankCandidates({
        candidates: toCandidates(testCase.candidates),
        profile: testCase.profile,
        currentRequest: { locale: testCase.locale, slots: testCase.currentRequest.slots },
      });
      expect(withMemory.map((entry) => entry.id)).toEqual(testCase.expectedMemoryOrder);
      // 排序前后候选 id 多重集合一致（不新增、不删除、不硬过滤）
      expect([...withMemory.map((entry) => entry.id)].sort()).toEqual(
        [...testCase.candidates.map((entry) => entry.id)].sort(),
      );
      // 价格字段未被改写
      for (const entry of withMemory) {
        expect(entry.payload.priceMinFen).toBe(100);
        expect(entry.payload.priceMaxFen).toBe(500);
      }
    });
  }
});

// ── 编排集成 ─────────────────────────────────────────────────────────────────

describe('编排集成：ConversationService + ConversationMemoryGate', () => {
  it('同意有效：L1 注入分类上下文并按价格带软排序', async () => {
    const gate = gateWith({ priceBand: 'mid', vehicleType: 'refrigerated_truck' });
    const { service, classifier } = buildService(gate);
    const result = await turn(service);

    expect(result.state).toBe('awaiting_choice');
    expect(result.choices).toHaveLength(3);
    expect(result.choices.map((choice) => choice.id)).toEqual(['B', 'A', 'C']);
    // 注入分类上下文的 L1 白名单提示（不含 ID/联系方式）
    expect(classifier.calls[0]?.context.memory?.profile?.priceBand).toBe('mid');
    expect(classifier.calls[0]?.context.memory?.profile?.vehicleType).toBe('refrigerated_truck');
  });

  it('未同意/撤回：无注入且恢复基础排序，候选集合不变', async () => {
    const gate = new ConversationMemoryGate({
      visitors: new FakeVisitors({
        profileConsentAt: new Date('2026-01-01T00:00:00.000Z'),
        consentRevokedAt: new Date('2026-02-01T00:00:00.000Z'),
        preferredLocale: 'zh-CN',
      }),
      profiles: new FakeProfiles({ priceBand: 'mid' }),
    });
    const { service, classifier } = buildService(gate);
    const result = await turn(service);

    expect(result.choices.map((choice) => choice.id)).toEqual(['A', 'B', 'C']);
    expect(classifier.calls[0]?.context.memory).toBeUndefined();
  });

  it('读取超时：完整降级为基础排序，不阻断对话', async () => {
    const gate = new ConversationMemoryGate({
      visitors: new FakeVisitors({ profileConsentAt: NOW, consentRevokedAt: null, preferredLocale: 'zh-CN' }),
      profiles: new NeverProfiles(),
      timeoutMs: 20,
    });
    const { service } = buildService(gate);
    const result = await turn(service);

    expect(result.state).toBe('awaiting_choice');
    expect(result.choices.map((choice) => choice.id)).toEqual(['A', 'B', 'C']);
  });
});
