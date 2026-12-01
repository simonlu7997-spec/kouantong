#!/usr/bin/env node
/**
 * scripts/eval-merchant-semantics.mts —— 商户语义检索路由评估（Phase 4）。
 *
 * 只评估**受控语义解析**（任务书 §9 的 "必须得到的语义"），不查数据库：
 * 词表归一是否正确、硬条件是否保留、query 是否还被当成店名。
 *
 * 用法：node --no-warnings scripts/eval-merchant-semantics.mts
 * 报告输出到 artifacts/（gitignore），只含 id / locale / 失败键，不含原始对话。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { routeMerchantSearchSemantics } from '../packages/domain-conversation/src/domain/merchant-search-semantics.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const fixturePath = path.resolve(ROOT, 'tests/fixtures/merchant-semantic-search-zh-ru-kk.json');

interface Case {
  id: string;
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  domain: 'hotel' | 'restaurant' | 'leisure';
  text: string;
  expected: Record<string, unknown>;
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as { version: string; cases: Case[] };

function check(slots: Record<string, unknown>, expected: Record<string, unknown>): string[] {
  const failures: string[] = [];
  for (const [key, value] of Object.entries(expected)) {
    if (key === 'noQuery') {
      if (slots.query !== undefined) failures.push('query 仍存在');
      continue;
    }
    if (key === 'noMerchantName') {
      if (slots.merchantName !== undefined) failures.push('merchantName 不应存在');
      continue;
    }
    if (key === 'noBedCount') {
      if (slots.bedCount !== undefined) failures.push('bedCount 不应存在');
      continue;
    }
    if (key === 'noKind') {
      if (slots.kind !== undefined) failures.push('kind 不应存在');
      continue;
    }
    if (key === 'offeringTerms') {
      const actual = String(slots.offeringTerms ?? '');
      for (const term of value as string[]) {
        if (!actual.includes(term)) failures.push('缺少项目 ' + term);
      }
      continue;
    }
    if (key === 'kindCodes') {
      const actual = String(slots.kindCodes ?? slots.kind ?? '');
      for (const code of value as string[]) {
        if (!actual.includes(code)) failures.push('缺少品类 ' + code);
      }
      continue;
    }
    if (slots[key] !== value) {
      failures.push(key + ': 期望 ' + String(value) + ' 实得 ' + String(slots[key]));
    }
  }
  return failures;
}

interface Row {
  id: string;
  locale: string;
  domain: string;
  failures: string[];
  slots: Record<string, unknown>;
}

const rows: Row[] = [];
for (const item of fixture.cases) {
  const routed = routeMerchantSearchSemantics({ domain: item.domain, term: item.text, text: item.text });
  rows.push({
    id: item.id,
    locale: item.locale,
    domain: item.domain,
    failures: check(routed.slots as Record<string, unknown>, item.expected),
    slots: routed.slots as Record<string, unknown>,
  });
}

const failed = rows.filter((row) => row.failures.length > 0);
const byLocale = new Map<string, { total: number; passed: number }>();
for (const row of rows) {
  const entry = byLocale.get(row.locale) ?? { total: 0, passed: 0 };
  entry.total += 1;
  if (row.failures.length === 0) entry.passed += 1;
  byLocale.set(row.locale, entry);
}

const accuracy = ((rows.length - failed.length) / rows.length) * 100;
console.log(
  '[eval:merchant:semantics] cases=' + rows.length + ' accuracy=' + accuracy.toFixed(1) + '%',
);
for (const [locale, entry] of byLocale) {
  console.log('  ' + locale + ': ' + ((entry.passed / entry.total) * 100).toFixed(1) + '% (' + entry.passed + '/' + entry.total + ')');
}
for (const row of failed) {
  console.log('  ✗ ' + row.id + ' [' + row.locale + '] ' + row.failures.join(' | '));
  console.log('     slots=' + JSON.stringify(row.slots));
}

mkdirSync(path.resolve(ROOT, 'artifacts'), { recursive: true });
writeFileSync(
  path.resolve(ROOT, 'artifacts/eval-merchant-semantics.json'),
  JSON.stringify(
    {
      fixture: fixture.version,
      at: new Date().toISOString(),
      total: rows.length,
      passed: rows.length - failed.length,
      accuracy: Number(accuracy.toFixed(1)),
      failures: failed.map((row) => ({ id: row.id, locale: row.locale, domain: row.domain, failures: row.failures })),
    },
    null,
    2,
  ),
);
