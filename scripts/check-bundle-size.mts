#!/usr/bin/env node
/**
 * scripts/check-bundle-size.mts —— 首屏 gzip 包体断言（ARCH_SPEC §10.6 第 4 条 / 审查 P2-5）
 *
 * 口径（与 vite 构建报告的 gzip 列一致）：
 *   「首屏资源」= index.html 自身 + 它直接引用的 <script src> 与
 *   <link rel="modulepreload"|"stylesheet" href>，逐个 gzip -9 后求和。
 * 阈值（ARCH_SPEC §10.6）：
 *   H5 首屏 gzip ≤ 350KB（不含按需音频）；后台首屏 gzip ≤ 700KB。
 *
 * 用法：
 *   pnpm test:bundle-size              # 先构建再断言
 *   pnpm test:bundle-size --no-build   # 直接断言现有 dist（用于发布 gate 复用产物）
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KB = 1024;
const BUILD = !process.argv.includes('--no-build');

/** 每个前端应用的首屏预算（KB，gzip）。 */
const TARGETS = [
  { name: 'h5', filter: '@ktt/h5', dir: path.join(ROOT, 'apps/h5/dist'), budgetKb: 350 },
  { name: 'admin', filter: '@ktt/admin', dir: path.join(ROOT, 'apps/admin/dist'), budgetKb: 700 },
];

/** 从 index.html 提取首屏资源引用（相对 dist 根的路径）。 */
export function firstScreenRefs(html) {
  const refs = new Set();
  const tagPattern = /<(script|link)\b[^>]*>/gi;
  for (const match of html.matchAll(tagPattern)) {
    const tag = match[0];
    const kind = (match[1] ?? '').toLowerCase();
    if (kind === 'script') {
      const src = /\bsrc="([^"]+)"/i.exec(tag)?.[1];
      if (src) refs.add(src);
      continue;
    }
    const rel = (/\brel="([^"]+)"/i.exec(tag)?.[1] ?? '').toLowerCase();
    if (rel !== 'modulepreload' && rel !== 'stylesheet') continue;
    const href = /\bhref="([^"]+)"/i.exec(tag)?.[1];
    if (href) refs.add(href);
  }
  return [...refs];
}

function resolveAssetRef(distDir, ref) {
  const cleaned = ref.replace(/^https?:\/\/[^/]+/i, '').replace(/^[./]+/, '/');
  const abs = path.resolve(distDir, '.' + cleaned);
  const root = path.resolve(distDir) + path.sep;
  if (!abs.startsWith(root)) throw new Error('资源路径越界：' + ref);
  return abs;
}

function gzipSizeKb(file) {
  if (!statSync(file).isFile()) throw new Error('缺失资源：' + file);
  return gzipSync(readFileSync(file), { level: 9 }).length / KB;
}

function checkTarget(target) {
  if (BUILD) {
    execFileSync('pnpm', ['--filter', target.filter, 'build'], { cwd: ROOT, stdio: 'inherit' });
  }
  const htmlPath = path.join(target.dir, 'index.html');
  const html = readFileSync(htmlPath, 'utf8');
  const entries = [{ ref: 'index.html', file: htmlPath }, ...firstScreenRefs(html).map((ref) => ({ ref, file: resolveAssetRef(target.dir, ref) }))];
  let totalKb = 0;
  console.log('[bundle] ' + target.name + ' 首屏（gzip）预算 ' + target.budgetKb + 'KB');
  for (const entry of entries) {
    const kb = gzipSizeKb(entry.file);
    totalKb += kb;
    console.log('  ' + kb.toFixed(2).padStart(9) + 'KB  ' + path.relative(ROOT, entry.file));
  }
  console.log('  ' + totalKb.toFixed(2).padStart(9) + 'KB  合计（预算 ' + target.budgetKb + 'KB）');
  return { name: target.name, totalKb, budgetKb: target.budgetKb, ok: totalKb <= target.budgetKb };
}

const results = TARGETS.map(checkTarget);
const failures = results.filter((result) => !result.ok);
if (failures.length > 0) {
  for (const failure of failures) {
    console.error(
      '[bundle] FAIL: ' + failure.name + ' 首屏 ' + failure.totalKb.toFixed(2) + 'KB 超过预算 ' + failure.budgetKb + 'KB',
    );
  }
  process.exitCode = 1;
} else {
  console.log('[bundle] BUNDLE_SIZE_OK');
}
