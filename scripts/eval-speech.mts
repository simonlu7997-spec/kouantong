#!/usr/bin/env node
/**
 * scripts/eval-speech.mts —— Task 19 语音评估（ARCH_SPEC §10.4 / §8）
 *
 * 运行方式：pnpm eval:speech [--fixture tests/fixtures/speech-manifest.json]
 * 指标：语音任务意图成功率 ≥85%；低置信度样本 100% 要求转写确认；ASR 失败 100% 走文本兜底。
 *
 * 说明：默认用 stub Provider（Gate C 决策：真实供应商待定）离线评估整条链路
 * （音频校验 → 转写 → 去重 → 意图理解 → 兜底），不依赖外网。
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { StubSpeechProvider, InMemoryAudioAssetStore } from '../packages/adapters/src/index.ts';
import { TranscriptionService } from '../packages/domain-communication/src/index.ts';
import { StubDeepSeekIntentClassifier } from '../packages/adapters/src/index.ts';
import { parseIntentResult } from '../packages/domain-conversation/src/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');

interface Sample {
  id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  transcript: string;
  confidence: number;
  expectedIntent: string | null;
  requiresConfirmation?: boolean;
  requiresFallback?: boolean;
  failure?: string;
}

interface Fixture {
  version: number;
  thresholds: { intentSuccessRate: number; confirmationRate: number; fallbackRate: number };
  samples: Sample[];
}

function argValue(flag: string): string | null {
  const index = process.argv.indexOf(flag);
  if (index === -1) return null;
  return process.argv[index + 1] ?? null;
}

const fixturePath = path.resolve(ROOT, argValue('--fixture') ?? 'tests/fixtures/speech-manifest.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Fixture;

const provider = new StubSpeechProvider();
const assets = new InMemoryAudioAssetStore();
let idSeq = 0;
const transcription = new TranscriptionService({
  provider,
  assets,
  clock: { now: () => new Date() },
  ids: { next: () => { idSeq += 1; return 'eval-audio-' + String(idSeq); } },
  retentionHours: 24,
});
const classifier = new StubDeepSeekIntentClassifier();

let intentTotal = 0;
let intentOk = 0;
let confirmationTotal = 0;
let confirmationOk = 0;
let fallbackTotal = 0;
let fallbackOk = 0;
const failures: string[] = [];

for (const sample of fixture.samples) {
  provider.setAvailable(true);
  provider.setTranscript(sample.transcript, sample.confidence);
  if (sample.failure === 'asr_failed') provider.failTranscribe(1);

  const result = await transcription.transcribe({
    visitorId: 'eval-visitor',
    locale: sample.locale,
    audio: randomBytes(256),
    mimeType: 'audio/wav',
  });

  if (sample.requiresFallback) {
    fallbackTotal += 1;
    if (result.fallback?.code === 'KTT_2601') fallbackOk += 1;
    else failures.push(sample.id + ': 期望文本兜底但得到 ' + String(result.fallback?.code));
    continue;
  }
  if (sample.requiresConfirmation) {
    confirmationTotal += 1;
    if (result.requiresConfirmation) confirmationOk += 1;
    else failures.push(sample.id + ': 期望转写确认但未标记');
    continue;
  }
  if (sample.expectedIntent) {
    intentTotal += 1;
    const raw = await classifier.classify({
      locale: sample.locale,
      text: result.text,
      allowedIntents: [
        'find_hotel',
        'book_hotel',
        'find_food',
        'find_leisure',
        'search_product',
        'track_order',
        'call_merchant',
        'navigate_merchant',
        'translate_short_text',
        'human_help',
      ] as never,
      context: { recentTurns: [], slotValues: {} },
    });
    const parsed = parseIntentResult(raw);
    const got = parsed.ok ? parsed.value.intent : null;
    if (got === sample.expectedIntent) intentOk += 1;
    else failures.push(sample.id + ': 期望意图 ' + sample.expectedIntent + ' 实际 ' + String(got));
  }
}

const intentRate = intentTotal === 0 ? 0 : intentOk / intentTotal;
const confirmationRate = confirmationTotal === 0 ? 1 : confirmationOk / confirmationTotal;
const fallbackRateResult = fallbackTotal === 0 ? 1 : fallbackOk / fallbackTotal;

console.log('语音评估夹具：' + fixturePath);
console.log('样本数：' + String(fixture.samples.length) + '（意图 ' + String(intentTotal) + '，确认 ' + String(confirmationTotal) + '，兜底 ' + String(fallbackTotal) + '）');
console.log('语音任务意图成功率：' + (intentRate * 100).toFixed(2) + '%（阈值 ' + (fixture.thresholds.intentSuccessRate * 100).toFixed(0) + '%）');
console.log('低置信度转写确认率：' + (confirmationRate * 100).toFixed(2) + '%');
console.log('ASR 失败文本兜底率：' + (fallbackRateResult * 100).toFixed(2) + '%');
if (failures.length > 0) for (const line of failures) console.log('失败样本：' + line);

const problems: string[] = [];
if (intentRate < fixture.thresholds.intentSuccessRate) problems.push('意图成功率低于阈值');
if (confirmationRate < fixture.thresholds.confirmationRate) problems.push('转写确认率低于阈值');
if (fallbackRateResult < fixture.thresholds.fallbackRate) problems.push('文本兜底率低于阈值');
if (problems.length > 0) {
  console.error('EVAL_SPEECH_FAILED: ' + problems.join('; '));
  process.exit(1);
}
console.log('EVAL_SPEECH_OK');
