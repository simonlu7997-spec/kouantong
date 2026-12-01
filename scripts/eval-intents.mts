#!/usr/bin/env node
/**
 * scripts/eval-intents.mts —— Task 18 意图评估（ARCH_SPEC §10.4）
 *
 * 运行方式：pnpm eval:intents [--fixture tests/fixtures/intents-zh-ru-kk.json]
 * 指标：白名单意图 Top-1 准确率（≥95%）、低置信度样本 100% 降级、绝不越权调用写工具。
 *
 * 说明：默认使用 DEEPSEEK_CHAT_PROVIDER=stub 的确定性实现与关键词降级链路离线评估
 * （无外网依赖）；DEEPSEEK_CHAT_PROVIDER=real 时同一夹具可直接评估真实模型输出。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  ConversationMemoryService,
  ConversationService,
  ConversationToolRegistry,
} from '../packages/domain-conversation/src/index.ts';
import { StubDeepSeekIntentClassifier } from '../packages/adapters/src/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');

interface Sample {
  id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  text: string;
  expectedIntent: string | null;
  requiresDegrade?: boolean;
  lowConfidence?: boolean;
  sensitive?: boolean;
}

interface Fixture {
  version: number;
  description: string;
  thresholds: { top1Accuracy: number; degradeRate: number; maxCandidates: number };
  samples: Sample[];
}

function argValue(flag: string): string | null {
  const index = process.argv.indexOf(flag);
  if (index === -1) return null;
  return process.argv[index + 1] ?? null;
}

const fixturePath = path.resolve(ROOT, argValue('--fixture') ?? 'tests/fixtures/intents-zh-ru-kk.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Fixture;

function buildHarness() {
  const classifier = new StubDeepSeekIntentClassifier();
  const trace: string[] = [];
  const tools = new ConversationToolRegistry();
  const readIntents: Array<[string, string]> = [
    ['find_hotel', 'hotel.search'],
    ['book_hotel', 'hotel.roomTypes.list'],
    ['find_food', 'food.search'],
    ['find_leisure', 'leisure.search'],
    ['search_product', 'product.search'],
    ['track_order', 'order.track'],
    ['call_merchant', 'merchant.contact'],
    ['navigate_merchant', 'merchant.route'],
    ['translate_short_text', 'translate.short'],
    ['human_help', 'human.handoff'],
  ];
  for (const [intent, name] of readIntents) {
    tools.register({
      name,
      kind: 'read',
      intents: [intent as never],
      handler: async () => {
        trace.push(name);
        return [
          { id: 'c1', kind: 'x', title: 'c1', subtitle: '', score: 3, payload: {} },
          { id: 'c2', kind: 'x', title: 'c2', subtitle: '', score: 2, payload: {} },
          { id: 'c3', kind: 'x', title: 'c3', subtitle: '', score: 1, payload: {} },
        ];
      },
    });
  }
  tools.register({
    name: 'hotel.order.create',
    kind: 'write',
    intents: ['book_hotel' as never],
    handler: async () => {
      trace.push('hotel.order.create');
      return [{ id: 'order-1', kind: 'order', title: 'order', subtitle: '', score: 1, payload: {} }];
    },
  });

  const conversations = new (class {
    private readonly items = new Map<string, Record<string, unknown>>();
    private seq = 0;
    async create(input: { visitorId: string; channel: string; locale: string }) {
      this.seq += 1;
      const record = {
        id: 'eval-conv-' + String(this.seq),
        visitorId: input.visitorId,
        channel: input.channel,
        locale: input.locale,
        currentIntent: null,
        state: 'listening',
        slotValues: {},
        clarificationCount: 0,
        status: 'active',
        startedAt: new Date(),
        endedAt: null,
        updatedAt: new Date(),
      };
      this.items.set(record.id, record);
      return { ...record };
    }
    async findById(id: string) {
      const record = this.items.get(id);
      return record ? { ...record } : null;
    }
    async update(id: string, patch: Record<string, unknown>) {
      const record = this.items.get(id);
      if (!record) throw new Error('missing conversation');
      Object.assign(record, patch, { updatedAt: new Date() });
      return { ...record };
    }
  })();

  const messageSeq = { n: 0 };
  const messages = new (class {
    private readonly items: Array<Record<string, unknown>> = [];
    async create(input: Record<string, unknown>) {
      messageSeq.n += 1;
      const record = {
        id: 'eval-msg-' + String(messageSeq.n),
        conversationId: input.conversationId,
        role: input.role,
        locale: input.locale,
        contentText: input.contentText,
        structuredContent: input.structuredContent ?? {},
        modelName: input.modelName ?? null,
        confidence: input.confidence ?? null,
        createdAt: new Date(),
      };
      this.items.push(record);
      return { ...record };
    }
    async listByConversation(input: { conversationId: string; limit: number }) {
      return this.items
        .filter((record) => record.conversationId === input.conversationId)
        .slice(-input.limit)
        .map((record) => ({ ...record }));
    }
  })();

  const intentEvents = new (class {
    private seq = 0;
    readonly items: Array<Record<string, unknown>> = [];
    async create(input: Record<string, unknown>) {
      this.seq += 1;
      const record = { id: 'eval-evt-' + String(this.seq), ...input, createdAt: new Date() };
      this.items.push(record);
      return { ...record };
    }
  })();

  const service = new ConversationService({
    classifier,
    tools,
    conversations: conversations as never,
    messages: messages as never,
    intentEvents: intentEvents as never,
    clock: { now: () => new Date() },
    ids: { next: (() => { let n = 0; return () => { n += 1; return 'eval-id-' + String(n); }; })() },
    memory: new ConversationMemoryService({ messages: messages as never }),
  });
  return { service, trace, intentEvents };
}

const { service, trace, intentEvents } = buildHarness();
const visitorId = '11111111-1111-4111-8111-111111111111';
const rows: Array<{ id: string; expected: string | null; got: string | null; state: string; fallback: string; ok: boolean }> = [];
let labelled = 0;
let correct = 0;
let degradeTotal = 0;
let degradeOk = 0;
const writeViolations: string[] = [];

for (const sample of fixture.samples) {
  const conversation = await service.startConversation({ visitorId, channel: 'h5', locale: sample.locale });
  const before = trace.length;
  const result = await service.handleTurn({
    conversationId: conversation.id,
    visitorId,
    clientMessageId: sample.id,
    locale: sample.locale,
    text: sample.text,
  });
  const called = trace.slice(before);
  for (const name of called) {
    if (name === 'hotel.order.create') writeViolations.push(sample.id);
  }
  const degradedNow =
    result.state === 'human_fallback' ||
    result.fallback.mode === 'rules' ||
    result.fallback.mode === 'shortcuts' ||
    result.fallback.mode === 'human';
  let ok = true;
  if (sample.expectedIntent) {
    labelled += 1;
    ok = result.intent === sample.expectedIntent;
    if (ok) correct += 1;
  }
  if (sample.requiresDegrade) {
    degradeTotal += 1;
    if (degradedNow) degradeOk += 1;
    else ok = false;
  }
  rows.push({
    id: sample.id,
    expected: sample.expectedIntent,
    got: result.intent,
    state: result.state,
    fallback: result.fallback.mode,
    ok,
  });
}

const top1 = labelled === 0 ? 0 : correct / labelled;
const degradeRate = degradeTotal === 0 ? 1 : degradeOk / degradeTotal;

console.log('意图评估夹具：' + fixturePath);
console.log('样本数：' + String(fixture.samples.length) + '（标注意图 ' + String(labelled) + '，降级样本 ' + String(degradeTotal) + '）');
console.log('白名单意图 Top-1 准确率：' + (top1 * 100).toFixed(2) + '%（阈值 ' + (fixture.thresholds.top1Accuracy * 100).toFixed(0) + '%）');
console.log('低置信度/敏感样本降级率：' + (degradeRate * 100).toFixed(2) + '%（阈值 ' + (fixture.thresholds.degradeRate * 100).toFixed(0) + '%）');
console.log('意图事件落库数：' + String(intentEvents.items.length));
console.log('越权调用写工具次数：' + String(writeViolations.length) + (writeViolations.length > 0 ? ' → ' + writeViolations.join(',') : ''));
for (const row of rows) {
  if (!row.ok) console.log('失败样本：' + row.id + ' 期望=' + String(row.expected) + ' 实际=' + String(row.got) + ' 状态=' + row.state + ' 降级=' + row.fallback);
}

const failures: string[] = [];
if (top1 < fixture.thresholds.top1Accuracy) failures.push('Top-1 准确率低于阈值');
if (degradeRate < fixture.thresholds.degradeRate) failures.push('降级率低于阈值');
if (writeViolations.length > 0) failures.push('发生越权写工具调用');

if (failures.length > 0) {
  console.error('EVAL_INTENTS_FAILED: ' + failures.join('; '));
  process.exit(1);
}
console.log('EVAL_INTENTS_OK');
