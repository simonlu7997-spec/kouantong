#!/usr/bin/env node
/**
 * scripts/ops/gen-manifest.mjs —— 构建产物完整性清单。
 *
 * 目的：解决「HTTP 200 + 文件存在」不足以保证内容完整的问题（2026-11-20 白屏事故：
 * 主包被截断 418KB 仍通过存在性检查）。构建结束时为每个产物记录 sha256 与字节数，
 * 发布脚本据此在同步前后逐文件校验。
 *
 * 用法：node scripts/ops/gen-manifest.mjs <dist-dir>
 * 输出：<dist-dir>/manifest.json
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const target = process.argv[2];
if (!target) {
  console.error('[manifest] 缺少目录参数');
  process.exit(1);
}

const rootDir = path.resolve(target);
const files = [];

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (!entry.isFile()) continue;
    const rel = path.relative(rootDir, full).split(path.sep).join('/');
    if (rel === 'manifest.json') continue;
    const buf = readFileSync(full);
    files.push({
      path: rel,
      bytes: statSync(full).size,
      sha256: createHash('sha256').update(buf).digest('hex'),
    });
  }
}

walk(rootDir);
files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

const manifest = {
  generatedAt: new Date().toISOString(),
  root: path.basename(rootDir),
  fileCount: files.length,
  totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
  files,
};

writeFileSync(path.join(rootDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('[manifest] ' + path.basename(rootDir) + ': ' + manifest.fileCount + ' 个文件, ' + manifest.totalBytes + ' 字节');
