/**
 * pnpm openapi:generate —— 生成 docs/openapi.json（确定性输出）。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ENDPOINTS } from '../src/registry.ts';
import { serializeOpenApiDocument } from '../src/openapi.ts';

function exists(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function findRepoRoot(start: string): string {
  let current = start;
  for (;;) {
    if (exists(join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = dirname(current);
    if (parent === current) return start;
    current = parent;
  }
}

function main(): void {
  const root = findRepoRoot(process.cwd());
  const target = join(root, 'docs/openapi.json');
  const content = serializeOpenApiDocument();
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
  const digest = createHash('sha256').update(content, 'utf8').digest('hex');
  console.log('[openapi] 端点 ' + ENDPOINTS.length + ' 个');
  console.log('[openapi] 写入 ' + target + '（' + content.length + ' bytes）');
  console.log('[openapi] sha256 ' + digest);
}

main();
