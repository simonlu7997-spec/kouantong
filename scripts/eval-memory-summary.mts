#!/usr/bin/env node
/**
 * scripts/eval-memory-summary.mts —— L2 摘要质量与脱敏评估（Phase 3）。
 *
 * 用法：pnpm eval:memory:summary [--real]
 *  - 默认 stub：离线确定性生成，验证脱敏链路、意图标签覆盖率与报告结构；
 *  - --real：走 DeepSeek 摘要生成器（需 DEEPSEEK_API_KEY，缺 Key 自动回退 stub）。
 *
 * 判定口径（任一不满足即失败）：
 *  1) PII 零泄漏：摘要文本不得出现手机号、证件号、银行卡号、精确坐标
 *  2) 意图标签命中：fixture 声明的 intentTags 必须全部出现在生成结果里
 *  3) 脱敏前置：喂给生成器的文本必须已脱敏（原文中的号码不得原样进入输入）
 *
 * 报告只含 id / locale / 判定结果，不含原文，写入 artifacts/。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { redactSensitiveText } from '../packages/contracts/src/index.ts';
import { createDeepSeekSummaryGenerator, StubDeepSeekSummaryGenerator } from '../packages/adapters/src/index.ts';
import { loadProjectEnv } from '../packages/config/src/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const FIXTURE = path.resolve(ROOT, 'tests/fixtures/memory-summary-eval-zh-ru-kk.json');

interface EvalCase {
  id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  messages: Array<{ role: 'user' | 'assistant'; text: string }>;
  expect: { intentTags: string[] };
}

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { version: string; cases: EvalCase[] };
const useReal = process.argv.includes('--real');
const env = loadProjectEnv();
const bundle = useReal
  ? createDeepSeekSummaryGenerator({
      mode: 'real',
      baseUrl: env.DEEPSEEK_BASE_URL,
      apiKey: env.DEEPSEEK_API_KEY ?? null,
      model: env.DEEPSEEK_CHAT_MODEL,
      timeoutMs: env.DEEPSEEK_TIMEOUT_MS,
    })
  : { generator: new StubDeepSeekSummaryGenerator(), mode: 'stub' as const };

const PII_PATTERNS: RegExp[] = [
  /\b1[3-9]\d{9}\b/,
  /\b\d{15,18}[0-9Xx]\b/,
  /\b\d{16,19}\b/,
  /-?\d+\.\d{4,}\s*,\s*-?\d+\.\d{4,}/,
];

const results: Array<{
  id: string;
  locale: string;
  intentHit: boolean;
  piiLeak: boolean;
  redactionOk: boolean;
}> = [];

for (const item of fixture.cases) {
  // 入库前已做 DLP；评估也走同一条脱敏路径，确保号码不会原样进入生成器。
  const redacted = item.messages.map((message) => redactSensitiveText(message.text));
  const redactionOk = item.messages.every((message, index) => {
    const hasPhone = /\b1[3-9]\d{9}\b/.test(message.text) || /\b\d{11}\b/.test(message.text);
    return !hasPhone || redacted[index] !== message.text;
  });

  const draft = await bundle.generator.summarize({
    conversationId: 'eval-' + item.id,
    visitorId: '00000000-0000-4000-8000-000000000000',
    locale: item.locale,
    previousText: null,
    messages: redacted.map((text, index) => ({
      id: 'm' + (index + 1),
      role: item.messages[index]!.role,
      text,
    })),
  });

  const piiLeak = PII_PATTERNS.some((pattern) => pattern.test(draft.text));
  const intentHit = item.expect.intentTags.every((tag) => draft.intentTags.includes(tag));
  results.push({ id: item.id, locale: item.locale, intentHit, piiLeak, redactionOk });
}

const total = results.length;
const intentHits = results.filter((row) => row.intentHit).length;
const piiLeaks = results.filter((row) => row.piiLeak).length;
const redactionFailures = results.filter((row) => !row.redactionOk).length;
const byLocale = ['zh-CN', 'ru-RU', 'kk-KZ'].map((locale) => {
  const rows = results.filter((row) => row.locale === locale);
  return { locale, cases: rows.length, intentHit: rows.filter((row) => row.intentHit).length };
});

const report = {
  kind: 'memory-summary-eval',
  mode: useReal ? bundle.mode : 'stub',
  fixtureVersion: fixture.version,
  ranAt: new Date().toISOString(),
  samples: total,
  intentHitRate: total === 0 ? 0 : Number((intentHits / total).toFixed(4)),
  piiLeaks,
  redactionFailures,
  byLocale,
  failures: results.filter((row) => !row.intentHit || row.piiLeak || !row.redactionOk).map((row) => row.id),
};

const outDir = path.join(ROOT, 'artifacts');
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
writeFileSync(path.join(outDir, 'eval-memory-summary-' + stamp + '.json'), JSON.stringify(report, null, 2) + '\n');

console.log(
  '[eval:memory:summary] mode=' + report.mode +
  ' samples=' + report.samples +
  ' intentHit=' + (report.intentHitRate * 100).toFixed(1) + '%' +
  ' piiLeaks=' + report.piiLeaks +
  ' redactionFailures=' + report.redactionFailures,
);
for (const row of byLocale) console.log('  ' + row.locale + ': ' + row.intentHit + '/' + row.cases);

if (report.piiLeaks > 0 || report.redactionFailures > 0) {
  console.error('摘要评估失败：存在 PII 泄漏或脱敏失效');
  process.exit(1);
}
if (report.intentHitRate < 1) {
  console.error('摘要评估失败：意图标签未全部命中');
  process.exit(1);
}
