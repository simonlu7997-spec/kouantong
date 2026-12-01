#!/usr/bin/env node
/**
 * scripts/check-speech-manifest.mts —— 语音评估集 manifest 的隐私与结构检查。
 *
 * 真实音频尚未提供时，本脚本验证 manifest 结构并确认「不含 PII 字段」。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const file = path.resolve(ROOT, 'tests/fixtures/xiaoer-speech-manifest.json');
const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
  status: string;
  items: Array<Record<string, unknown>>;
};

const FORBIDDEN_KEYS = ['phone', 'mobile', 'contactPhone', 'lat', 'lng', 'latitude', 'longitude', 'address', 'name', 'token', 'rawAudioPath'];
const issues: string[] = [];

for (const item of manifest.items) {
  for (const key of Object.keys(item)) {
    if (FORBIDDEN_KEYS.includes(key)) issues.push('manifest 含禁止字段：' + key);
  }
}

console.log('[check-speech-manifest] status=' + manifest.status + ' items=' + manifest.items.length + ' issues=' + issues.length);
if (manifest.status === 'awaiting-user-audio') {
  console.log('真实授权音频尚未提供：语音层不得切到 on（见 docs/XIAOER_INTELLIGENCE_V1.md §6）。');
}
if (issues.length > 0) {
  console.error(issues.join('\n'));
  process.exit(1);
}
