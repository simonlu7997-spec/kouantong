/**
 * @ktt/domain-catalog / domain / content-hash —— 源内容规范化与内容哈希
 * （ARCH_SPEC §6.3 规则 4：向量仅在 content_hash 变化时重算；翻译失败不得覆盖上一版有效文本）
 *
 * content_hash 描述「生成该翻译的源（中文）内容」。源内容未变时，翻译与向量都不重算。
 */
import { createHash } from 'node:crypto';

export interface SourceContentInput {
  titleZh: string;
  descriptionZh?: string | null;
  keywords?: string[];
}

/** 归一化：NFC 规范化、去首尾空白、压缩内部空白；保证等价文本得到同一哈希。 */
export function normalizeSourceText(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** 组装参与哈希的规范化源文本（字段以换行分隔，避免相邻字段歧义）。 */
export function buildSourceDocument(input: SourceContentInput): string {
  const parts = [normalizeSourceText(input.titleZh)];
  if (input.descriptionZh) parts.push(normalizeSourceText(input.descriptionZh));
  if (input.keywords && input.keywords.length > 0) {
    parts.push(input.keywords.map((keyword) => normalizeSourceText(keyword)).filter(Boolean).sort().join(' '));
  }
  return parts.join('\n');
}

/** 计算 64 位小写十六进制 SHA-256（对应 DB 列 content_hash char(64)）。 */
export function computeContentHash(input: SourceContentInput): string {
  return createHash('sha256').update(buildSourceDocument(input), 'utf8').digest('hex');
}

/**
 * 从译文标题派生检索关键词（保持确定性、无需外部依赖）。
 * 分词规则：按非字母数字/西里尔字符切分，去重并保留出现顺序，最多 12 个。
 */
export function deriveKeywords(translatedTitle: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of translatedTitle.split(/[^\p{L}\p{N}]+/u)) {
    const token = raw.toLowerCase();
    if (token.length < 2 || seen.has(token)) continue;
    seen.add(token);
    result.push(token);
    if (result.length >= 12) break;
  }
  return result;
}
