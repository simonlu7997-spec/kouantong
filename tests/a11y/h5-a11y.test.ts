/**
 * tests/a11y/h5-a11y.test.ts —— H5 核心页面无障碍静态 gate（ARCH_SPEC §10.6 第 5 条 / 审查 P2-5）
 *
 * ⚠️ 依赖偏差说明：ARCH_SPEC 建议用 axe-core 做组件级检查，但 axe-core 属于「新增依赖」，
 * 与本任务硬约束（不得新增依赖）冲突。本 gate 因此用零依赖、确定性的静态规则替代浏览器内
 * axe 扫描，覆盖严重级别、且可静态判定的用例：文档语言/视口/标题、图片替代文本、
 * 交互元素语义（禁止在非交互元素上挂 onClick）、表单控件可访问名称、正 tabindex。
 * 若需真实浏览器 + axe 全量规则，需先批准新增依赖，再以 axe 结果替换/补充本文件。
 *
 * WCAG 2.2 覆盖边界：本层为自定义静态规则，不绑定 axe tag。WCAG 2.2 新增的 AA 级准则
 * （代表项 2.5.8 Target Size (Minimum)）依赖真实布局度量，无法静态判定，
 * 统一由第二层（tests/e2e/a11y.spec.ts，tags 含 wcag22aa 且显式启用 target-size）覆盖。
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCE_DIRS = [path.join(ROOT, 'apps/h5/src'), path.join(ROOT, 'packages/ui/src')];
const HTML_FILES = [path.join(ROOT, 'apps/h5/index.html'), path.join(ROOT, 'apps/admin/index.html')];
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx']);

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) out.push(full);
  }
  return out;
}

function rel(file: string): string {
  return path.relative(ROOT, file);
}

const SOURCES = SOURCE_DIRS.flatMap(listSourceFiles).map((file) => ({ file, text: readFileSync(file, 'utf8') }));

interface Violation {
  file: string;
  rule: string;
  detail: string;
}

const violations: Violation[] = [];
function report(file: string, rule: string, detail: string): void {
  violations.push({ file: rel(file), rule, detail });
}

describe('H5 无障碍静态规则（ARCH_SPEC §10.6）', () => {
  // 每条规则独立判定：清空上一条用例累积的违规项（避免跨用例串扰）。
  beforeEach(() => {
    violations.length = 0;
  });

  it('文档声明了语言、视口、字符集与非空标题', () => {
    for (const file of HTML_FILES) {
      const html = readFileSync(file, 'utf8');
      if (!/<html\b[^>]*\blang="[^"]+"/i.test(html)) report(file, 'html-lang', '缺少 <html lang="...">');
      const viewport = /<meta\b[^>]*name="viewport"[^>]*content="([^"]*)"/i.exec(html)?.[1] ?? '';
      if (!/width=device-width/i.test(viewport)) report(file, 'viewport', 'viewport 缺少 width=device-width');
      if (!/<meta\b[^>]*charset=/i.test(html)) report(file, 'charset', '缺少 <meta charset>');
      const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? '';
      if (title === '') report(file, 'title', '缺少非空 <title>');
    }
    expect(violations).toEqual([]);
  });

  it('图片元素提供替代文本（img 必须有 alt）', () => {
    for (const { file, text } of SOURCES) {
      for (const match of text.matchAll(/<img\b[^>]*>/g)) {
        if (!/\balt=/.test(match[0])) report(file, 'img-alt', match[0].replace(/\s+/g, ' ').slice(0, 80));
      }
    }
    expect(violations).toEqual([]);
  });

  it('不在非交互元素上直接绑定 onClick（须用 button/链接等语义元素）', () => {
    const nonInteractive = 'div|span|li|p|section|ul|ol|td|tr|header|footer|main';
    for (const { file, text } of SOURCES) {
      const pattern = new RegExp('<(?:' + nonInteractive + ')\\b[^>]*\\bonClick=', 'i');
      for (const match of text.matchAll(new RegExp(pattern.source, 'gi'))) {
        report(file, 'interactive-semantics', match[0].replace(/\s+/g, ' ').slice(0, 80));
      }
    }
    expect(violations).toEqual([]);
  });

  it('表单控件具有可访问名称（aria-label / aria-labelledby / 包裹 label）', () => {
    for (const { file, text } of SOURCES) {
      for (const match of text.matchAll(/<(input|select|textarea)\b[^>]*>/g)) {
        const tag = match[0];
        if (/\baria-label(?:ledby)?=/.test(tag) || /\btitle=/.test(tag)) continue;
        const start = match.index ?? 0;
        const lastLabelOpen = text.lastIndexOf('<label', start);
        const lastLabelClose = text.lastIndexOf('</label>', start);
        if (lastLabelOpen > lastLabelClose) continue;
        report(file, 'control-name', tag.replace(/\s+/g, ' ').slice(0, 80));
      }
    }
    expect(violations).toEqual([]);
  });

  it('不使用正的 tabindex（打乱自然焦点顺序）', () => {
    for (const { file, text } of SOURCES) {
      for (const match of text.matchAll(/tabindex=(?:"([0-9]+)"|\{(\d+)\})/gi)) {
        const value = Number(match[1] ?? match[2] ?? '0');
        if (value > 0) report(file, 'positive-tabindex', match[0]);
      }
    }
    expect(violations).toEqual([]);
  });

  it('原生 button 显式声明 type（避免隐式 submit 行为）', () => {
    for (const { file, text } of SOURCES) {
      for (const match of text.matchAll(/<button\b[^>]*>/g)) {
        if (!/\btype=/.test(match[0])) report(file, 'button-type', match[0].replace(/\s+/g, ' ').slice(0, 80));
      }
    }
    expect(violations).toEqual([]);
  });
});
