/**
 * tests/conversation/fakes —— 会话编排的无数据库替身（Task 18）。
 * 领域 Port 以内存实现满足，保证对话测试完全离线（不依赖外网/数据库）。
 */
import type {
  ConversationCreateInput,
  ConversationMessageCreateInput,
  ConversationMessageRecord,
  ConversationMessageRepositoryPort,
  ConversationRepositoryPort,
  ConversationUpdateInput,
  ConversationRecord,
  ClockPort,
  IdGeneratorPort,
  IntentEventCreateInput,
  IntentEventRecord,
  IntentEventRepositoryPort,
} from '../../packages/domain-conversation/src/index.ts';

export class FakeClock implements ClockPort {
  private current: Date;

  constructor(iso = '2026-10-08T10:00:00.000Z') {
    this.current = new Date(iso);
  }

  now(): Date {
    return new Date(this.current);
  }

  advanceMs(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class FakeIds implements IdGeneratorPort {
  private counter = 0;

  next(): string {
    this.counter += 1;
    return '00000000-0000-4000-8000-' + String(this.counter).padStart(12, '0');
  }
}

export class InMemoryConversationRepository implements ConversationRepositoryPort {
  private readonly records = new Map<string, ConversationRecord>();
  private seq = 0;

  async create(input: ConversationCreateInput): Promise<ConversationRecord> {
    this.seq += 1;
    const now = new Date('2026-10-08T10:00:00.000Z');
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
      startedAt: now,
      endedAt: null,
      updatedAt: now,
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

export class InMemoryMessageRepository implements ConversationMessageRepositoryPort {
  private readonly records: ConversationMessageRecord[] = [];
  private seq = 0;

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
      createdAt: new Date(2026, 9, 8, 10, 0, this.seq),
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

  /** P2-4：与数据库实现同口径——按会话 + 用户消息 + structuredContent.clientMessageId 查找。 */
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

export class InMemoryIntentEventRepository implements IntentEventRepositoryPort {
  readonly events: IntentEventRecord[] = [];
  private seq = 0;

  async create(input: IntentEventCreateInput): Promise<IntentEventRecord> {
    this.seq += 1;
    const record: IntentEventRecord = {
      id: 'evt-' + String(this.seq),
      conversationId: input.conversationId,
      messageId: input.messageId,
      intent: input.intent,
      confidence: input.confidence,
      slots: input.slots,
      outcome: input.outcome,
      createdAt: new Date(),
    };
    this.events.push(record);
    return { ...record };
  }
}
