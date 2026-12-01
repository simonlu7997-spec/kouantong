#!/usr/bin/env node
/**
 * scripts/eval-xiaoer-decision.mts —— 小二哥智能层 v1 · 文本决策集评估。
 *
 * 用法：pnpm eval:xiaoer:decision [--real]
 *  - 默认 stub：验证契约、状态机与安全边界（离线，无外网）。
 *  - --real：用真实 DeepSeek 分类器评估准确率（需要 DEEPSEEK_API_KEY）。
 *
 * 报告输出到 artifacts/（已 gitignore），只含 id / locale / intent / 时间 / 版本，
 * 不含原始对话、手机号、坐标。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { INTENT_WHITELIST, parseIntentResult } from '../packages/domain-conversation/src/index.ts';
import { createDeepSeekClassifier, StubDeepSeekIntentClassifier } from '../packages/adapters/src/index.ts';
import { loadProjectEnv } from '../packages/config/src/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const fixturePath = path.resolve(ROOT, 'tests/fixtures/xiaoer-decision-zh-ru-kk.json');
const useReal = process.argv.includes('--real');

interface Item {
  id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  text: string;
  variant: string;
  tags: string[];
  expected: { intent: string; act: string; allowedTools: string[]; allowToolCall: boolean };
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as { version: string; items: Item[] };

// 修复：此前 `--real` 只是给报告打标签，实际始终用 Stub 分类器，
// 导致 real 与 stub 数字完全相同（假的“真实模型基线”）。
const env = loadProjectEnv();
// --limit=N：按语种分层取 N 条（N/3 每种），用于快速回归；缺省跑全量。
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
const limit = limitArg ? Math.max(0, Number(limitArg.split('=')[1])) : 0;
const items =
  limit > 0
    ? ['zh-CN', 'ru-RU', 'kk-KZ'].flatMap((locale) =>
        fixture.items.filter((item) => item.locale === locale).slice(0, Math.ceil(limit / 3)),
      )
    : fixture.items;

const classifier = useReal
  ? (() => {
      if (env.DEEPSEEK_CHAT_PROVIDER !== 'real') {
        throw new Error('--real 需要 DEEPSEEK_CHAT_PROVIDER=real（当前为 ' + env.DEEPSEEK_CHAT_PROVIDER + '）');
      }
      return createDeepSeekClassifier({
        mode: 'real',
        baseUrl: env.DEEPSEEK_BASE_URL,
        apiKey: env.DEEPSEEK_API_KEY ?? null,
        model: env.DEEPSEEK_CHAT_MODEL,
        timeoutMs: env.DEEPSEEK_TIMEOUT_MS,
      }).classifier;
    })()
  : new StubDeepSeekIntentClassifier();
const results: Array<{ id: string; locale: string; expected: string; actual: string | null; ok: boolean }> = [];

for (const item of items) {
  const raw = await classifier.classify({
    locale: item.locale,
    text: item.text,
    allowedIntents: INTENT_WHITELIST,
    context: { recentTurns: [], slotValues: {} },
  });
  const parsed = parseIntentResult(raw, { locale: item.locale });
  const actual = parsed.ok ? parsed.value.intent : null;
  results.push({ id: item.id, locale: item.locale, expected: item.expected.intent, actual, ok: actual === item.expected.intent });
}

const total = results.length;
const correct = results.filter((row) => row.ok).length;
const accuracy = total === 0 ? 0 : correct / total;

const byLocale = ['zh-CN', 'ru-RU', 'kk-KZ'].map((locale) => {
  const rows = results.filter((row) => row.locale === locale);
  const hit = rows.filter((row) => row.ok).length;
  return { locale, total: rows.length, correct: hit, accuracy: rows.length === 0 ? 0 : Number((hit / rows.length).toFixed(4)) };
});

const failures = results.filter((row) => !row.ok).slice(0, 40).map((row) => row.id);

// 混淆矩阵（expected → actual）
const confusion: Record<string, Record<string, number>> = {};
for (const row of results) {
  confusion[row.expected] ??= {};
  const key = row.actual ?? 'null';
  confusion[row.expected][key] = (confusion[row.expected][key] ?? 0) + 1;
}

const report = {
  kind: 'xiaoer-decision',
  mode: useReal ? 'real' : 'stub',
  fixtureVersion: fixture.version,
  model: classifier.model,
  promptVersion: 'intent-v1',
  ranAt: new Date().toISOString(),
  samples: total,
  accuracy: Number(accuracy.toFixed(4)),
  ci95: Number((1.96 * Math.sqrt((accuracy * (1 - accuracy)) / Math.max(total, 1))).toFixed(4)),
  byLocale,
  failures,
  confusion,
};

const outDir = path.join(ROOT, 'artifacts');
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
writeFileSync(path.join(outDir, 'eval-xiaoer-decision-' + stamp + '.json'), JSON.stringify(report, null, 2) + '\n');
writeFileSync(
  path.join(outDir, 'eval-xiaoer-decision-' + stamp + '.md'),
  ['# 小二哥决策集评估（' + report.mode + '）', '',
   '- 样本：' + report.samples,
   '- 总体准确率：' + (report.accuracy * 100).toFixed(1) + '%（95% CI ±' + (report.ci95 * 100).toFixed(1) + '）',
   ...report.byLocale.map((row) => '- ' + row.locale + '：' + row.correct + '/' + row.total + ' = ' + (row.accuracy * 100).toFixed(1) + '%'),
   '', '## 失败样本 ID（最多 40）', report.failures.join(', ') || '（无）', ''].join('\n'),
);

console.log('[eval:xiaoer:decision] mode=' + report.mode + ' samples=' + total + ' accuracy=' + (accuracy * 100).toFixed(1) + '%');
for (const row of byLocale) console.log('  ' + row.locale + ': ' + (row.accuracy * 100).toFixed(1) + '%');
if (report.mode === 'real' && accuracy < 0.85) {
  console.error('真实模型准确率低于 0.85 门槛');
  process.exit(1);
}
