/**
 * 集成测试：实时语音链路**一次语音只调用一次 LLM**（ARCH_SPEC v1.0.4 §7.9 / Task 25 修复）。
 *
 * 改造前：语音网关跑一次 LLM 生成 assistant.text；H5 收到 asr.final 后再调用
 *         HTTP POST /conversations/:id/messages 取 3 选 1 → 同一句话第二次 LLM 调用（共 2 次）。
 * 改造后：assistant.text 原子回传 §7.3 结构化结果，客户端直接渲染 → 共 1 次。
 *
 * 计数桩 = 真实意图分类器（LLM 通道边界，StubDeepSeekIntentClassifier 记录每次 classify）。
 * 断言：一次语音链路分类器调用次数 === 1；结构化字段可被 §7.3 conversationMessageDataSchema 直接解析；
 * 候选上限 3；并量化对比模拟旧客户端的第二次调用（= 2）。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publicApi, SPEECH_EVENTS } from '../../packages/contracts/src/index.ts';
import {
  ConversationMemoryService,
  ConversationService,
  ConversationToolRegistry,
  systemClock,
  type ChoiceCandidate,
  type ConversationCreateInput,
  type ConversationMessageCreateInput,
  type ConversationMessageRecord,
  type ConversationMessageRepositoryPort,
  type ConversationRecord,
  type ConversationRepositoryPort,
  type ConversationUpdateInput,
  type IdGeneratorPort,
} from '../../packages/domain-conversation/src/index.ts';
import {
  SpeechRealtimeGatewayService,
  type AsrUpstreamEvents,
  type AsrUpstreamSession,
  type RealtimeSpeechUpstreamPort,
  type ReplyGeneratorPort,
  type SpeechLocale,
  type TtsUpstreamSession,
} from '../../packages/domain-communication/src/index.ts';
import { StubDeepSeekIntentClassifier } from '../../packages/adapters/src/index.ts';
import { createReplyGenerator } from '../../apps/api/src/bootstrap/communication.ts';
import type { ConversationUseCases } from '../../apps/api/src/bootstrap/conversation.ts';
import { FakeClock, FakeIds, InMemoryIntentEventRepository } from '../conversation/fakes.ts';
import {
  buildSpeechGatewayTestServer,
  openSpeechSocket,
  recordSocket,
  type SpeechGatewayTestServer,
} from '../../apps/api/src/testing/speech-gateway-harness.ts';
import { signVisitorCookie } from '../../packages/domain-identity/src/index.ts';

const ACCESS_TOKEN_SECRET = 'test-secret-test-secret-test-secret-32';
const VISITOR_COOKIE_SECRET = 'test-visitor-cookie-secret-test-secret-32';
const VISITOR_ID = '11111111-1111-4111-8111-111111111111';
const AUDIO_FRAME = Buffer.alloc(1280, 1);
const FINAL_TEXT = '找宾馆 2026-10-10 入住 2026-10-12 退房';
const VISITOR_COOKIE = 'kt_vid=' + signVisitorCookie(VISITOR_ID, VISITOR_COOKIE_SECRET);

/** id 为 uuid 形状的内存仓储，使 §7.3 Schema（messageId/conversationId 为 uuid）可直接校验。 */
class UuidConversationRepository implements ConversationRepositoryPort {
  private readonly ids: IdGeneratorPort;
  private readonly records = new Map<string, ConversationRecord>();
  constructor(ids: IdGeneratorPort) { this.ids = ids; }
  async create(input: ConversationCreateInput): Promise<ConversationRecord> {
    const now = new Date('2026-10-08T10:00:00.000Z');
    const record: ConversationRecord = {
      id: this.ids.next(), visitorId: input.visitorId, channel: input.channel, locale: input.locale,
      currentIntent: null, state: 'listening', slotValues: {}, clarificationCount: 0,
      status: 'active', startedAt: now, endedAt: null, updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record };
  }
  async findById(id: string): Promise<ConversationRecord | null> {
    const record = this.records.get(id);
    return record ? { ...record, slotValues: { ...record.slotValues } } : null;
  }
  async update(id: string, patch: ConversationUpdateInput): Promise<ConversationRecord> {
    const record = this.records.get(id);
    if (!record) throw new Error('conversation not found: ' + id);
    if (patch.currentIntent !== undefined) record.currentIntent = patch.currentIntent;
    if (patch.state !== undefined) record.state = patch.state as ConversationRecord['state'];
    if (patch.slotValues !== undefined) record.slotValues = { ...patch.slotValues };
    if (patch.clarificationCount !== undefined) record.clarificationCount = patch.clarificationCount;
    if (patch.status !== undefined) record.status = patch.status;
    if (patch.endedAt !== undefined) record.endedAt = patch.endedAt;
    record.updatedAt = new Date();
    return { ...record, slotValues: { ...record.slotValues } };
  }
}

class UuidMessageRepository implements ConversationMessageRepositoryPort {
  private readonly ids: IdGeneratorPort;
  private readonly records: ConversationMessageRecord[] = [];
  constructor(ids: IdGeneratorPort) { this.ids = ids; }
  async create(input: ConversationMessageCreateInput): Promise<ConversationMessageRecord> {
    const record: ConversationMessageRecord = {
      id: this.ids.next(), conversationId: input.conversationId, role: input.role, locale: input.locale,
      contentText: input.contentText, structuredContent: input.structuredContent ?? {},
      modelName: input.modelName ?? null, confidence: input.confidence ?? null, createdAt: new Date(),
    };
    this.records.push(record);
    return { ...record };
  }
  async listByConversation(input: { conversationId: string; limit: number; before?: Date }): Promise<ConversationMessageRecord[]> {
    const matching = this.records.filter(
      (record) =>
        record.conversationId === input.conversationId &&
        (input.before === undefined || record.createdAt.getTime() < input.before.getTime()),
    );
    return matching.slice(-input.limit).map((record) => ({ ...record }));
  }
  /** P2-4：与 tests/conversation/fakes.ts 同口径——按会话 + 用户消息 + structuredContent.clientMessageId 查重。 */
  async findByClientMessageId(input: {
    conversationId: string;
    clientMessageId: string;
  }): Promise<ConversationMessageRecord | null> {
    const found = this.records.find((record) => {
      if (record.conversationId !== input.conversationId || record.role !== 'user') return false;
      const structured = record.structuredContent as { clientMessageId?: unknown } | null | undefined;
      return structured?.clientMessageId === input.clientMessageId;
    });
    return found ? { ...found } : null;
  }
}

function candidate(id: string, score: number): ChoiceCandidate {
  return { id, kind: 'hotel', title: 'T-' + id, subtitle: 'S-' + id, score, payload: { nightlyPriceFen: 20000 } };
}

class FakeAsrSession implements AsrUpstreamSession {
  private aborted = false;
  constructor(private readonly events: AsrUpstreamEvents) {}
  appendAudio(): void {
    if (this.aborted) return;
    this.events.onPartial(FINAL_TEXT.slice(0, 2), ['zh-CN']);
  }
  finish(): Promise<void> {
    this.events.onFinal(FINAL_TEXT, ['zh-CN'], 0.96);
    return Promise.resolve();
  }
  abort(): void { this.aborted = true; }
}

class FakeUpstream implements RealtimeSpeechUpstreamPort {
  readonly providerName = 'stub' as const;
  isAvailable(): boolean { return true; }
  async openAsrSession(input: { events: AsrUpstreamEvents }): Promise<AsrUpstreamSession> {
    return new FakeAsrSession(input.events);
  }
  async openTtsSession(): Promise<TtsUpstreamSession> {
    return {
      encoding: 'pcm_s16le', sampleRateHz: 24000, channels: 1, abort: () => undefined,
      synthesize: async (_text: string, onAudio: (chunk: Buffer) => void) => {
        onAudio(Buffer.alloc(480));
        return { durationMs: 20 };
      },
    };
  }
}

interface Harness {
  gateway: SpeechRealtimeGatewayService;
  classifier: StubDeepSeekIntentClassifier;
  useCases: ConversationUseCases;
  replyCalls: () => number;
}

function buildHarness(): Harness {
  const ids = new FakeIds();
  const conversations = new UuidConversationRepository(ids);
  const messages = new UuidMessageRepository(ids);
  const intentEvents = new InMemoryIntentEventRepository();
  const classifier = new StubDeepSeekIntentClassifier();
  const tools = new ConversationToolRegistry();
  tools.register({
    name: 'hotel.search',
    kind: 'read',
    intents: ['find_hotel'],
    handler: async () => [candidate('h1', 3), candidate('h2', 2), candidate('h3', 1)],
  });
  const service = new ConversationService({
    classifier, tools, conversations, messages, intentEvents,
    clock: new FakeClock(), ids,
    memory: new ConversationMemoryService({ messages }),
  });
  const useCases: ConversationUseCases = {
    service, tools, messages, classifierMode: 'stub', classifierModel: 'stub-intent',
  };
  let replyCalls = 0;
  const base = createReplyGenerator(useCases);
  const replies: ReplyGeneratorPort = {
    async reply(input) { replyCalls += 1; return base.reply(input); },
  };
  const gateway = new SpeechRealtimeGatewayService({
    upstream: new FakeUpstream(), replies, clock: systemClock,
    ids: { next: () => randomUUID() }, sessionTtlSeconds: 30,
  });
  return { gateway, classifier, useCases, replyCalls: () => replyCalls };
}

function startEvent(overrides: Record<string, unknown> = {}) {
  return {
    event: 'speech.start',
    requestId: 'req-' + randomUUID(),
    locale: 'zh-CN',
    audio: { encoding: 'pcm_s16le', sampleRateHz: 16000, bitsPerSample: 16, channels: 1 },
    tts: { enabled: false },
    ...overrides,
  };
}

let server: SpeechGatewayTestServer;
let harness: Harness;

beforeAll(async () => {
  harness = buildHarness();
  server = await buildSpeechGatewayTestServer({
    gateway: harness.gateway,
    accessTokenSecret: ACCESS_TOKEN_SECRET,
    visitorCookieSecret: VISITOR_COOKIE_SECRET,
  });
});

afterAll(async () => { await server.close(); });

describe('实时语音：一次语音一次 LLM（§7.9 结构化结果原子回传）', () => {
  it('主链路分类器（LLM）调用次数 === 1，assistant.text 结构化字段与 §7.3 Schema 一致', { timeout: 15000 }, async () => {
    const { socket } = await openSpeechSocket({ url: server.url, cookie: VISITOR_COOKIE });
    expect(socket).not.toBeNull();
    const recorded = recordSocket(socket as never);
    recorded.sendJson(startEvent());
    await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
    recorded.sendBinary(AUDIO_FRAME);
    recorded.sendJson({ event: 'speech.end', requestId: 'req-end', reason: 'user_stop' });
    await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.assistantText));
    await recorded.waitForClose();

    // 关键断言：一次语音链路只触发一次 LLM（分类器调用）。
    expect(harness.replyCalls()).toBe(1);
    expect(harness.classifier.calls.length).toBe(1);

    const assistant = recorded.events.find((event) => event.event === SPEECH_EVENTS.assistantText) as Record<string, unknown>;
    expect(typeof assistant.conversationId).toBe('string');
    expect(typeof assistant.state).toBe('string');
    expect(Array.isArray(assistant.choices)).toBe(true);
    expect((assistant.choices as unknown[]).length).toBe(3);
    expect((assistant.choices as unknown[]).length).toBeLessThanOrEqual(3);

    // 结构化字段可直接被 §7.3 响应 Schema 解析（同名同义，无 WS 专用定义）。
    const parsed = publicApi.conversationMessageDataSchema.safeParse({
      assistantMessage: assistant.assistantMessage,
      state: assistant.state,
      intent: assistant.intent,
      missingSlots: assistant.missingSlots,
      choices: assistant.choices,
      fallback: assistant.fallback,
    });
    expect(parsed.success).toBe(true);
    expect((assistant.assistantMessage as Record<string, unknown>).text).toBe(assistant.text);

    // 量化对比：改造前旧客户端会再调用一次 HTTP /messages（= 第二次 LLM 调用）。
    const conversationId = assistant.conversationId as string;
    const legacy = harness.useCases;
    const replyPort = createReplyGenerator(legacy);
    await replyPort.reply({ visitorId: VISITOR_ID, locale: 'zh-CN' as SpeechLocale, text: FINAL_TEXT, conversationId });
    expect(harness.classifier.calls.length).toBe(2);
    console.log('[single-llm] 改造前(WS+HTTP第二次)=2 次 LLM 调用 → 改造后(仅 WS)=1 次');
  });

  it('旧服务端：assistant.text 不含结构化字段（客户端据此走 HTTP 降级）', { timeout: 15000 }, async () => {
    const legacyReplies: ReplyGeneratorPort = {
      async reply(input) { return { text: '旧服务端文本回答', locale: input.locale, fallback: false }; },
    };
    const gateway = new SpeechRealtimeGatewayService({
      upstream: new FakeUpstream(), replies: legacyReplies, clock: systemClock,
      ids: { next: () => randomUUID() }, sessionTtlSeconds: 30,
    });
    const legacyServer = await buildSpeechGatewayTestServer({
      gateway,
      accessTokenSecret: ACCESS_TOKEN_SECRET,
      visitorCookieSecret: VISITOR_COOKIE_SECRET,
    });
    try {
      const { socket } = await openSpeechSocket({ url: legacyServer.url, cookie: VISITOR_COOKIE });
      const recorded = recordSocket(socket as never);
      recorded.sendJson(startEvent());
      await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
      recorded.sendBinary(AUDIO_FRAME);
      recorded.sendJson({ event: 'speech.end', requestId: 'req-end', reason: 'user_stop' });
      await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.assistantText));
      await recorded.waitForClose();
      const assistant = recorded.events.find((event) => event.event === SPEECH_EVENTS.assistantText) as Record<string, unknown>;
      expect(assistant.text).toBe('旧服务端文本回答');
      expect(assistant.assistantMessage).toBeUndefined();
      expect(assistant.state).toBeUndefined();
      expect(assistant.choices).toBeUndefined();
    } finally {
      await legacyServer.close();
    }
  });
});
