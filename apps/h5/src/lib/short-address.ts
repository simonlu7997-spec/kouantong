/**
 * @ktt/h5 / lib / short-address —— 地址展示简化（2026-11-05 需求）
 *
 * 目标：把「新疆维吾尔自治区伊犁哈萨克自治州霍尔果斯市…」这类行政前缀去掉，
 * 只保留到「市」一级，并在超长时截断，让卡片/列表更清爽。
 *
 * 约束：
 * - 只削「开头」的行政前缀，绝不改动中间或结尾内容；
 * - 不匹配到前缀就原样返回（外地地址、俄语/哈萨克语地址不受影响）；
 * - 「兵团六十二团」等片区标识保留（用户明确要求）；
 * - 纯展示用途，坐标导航不受影响。
 */

/** 需要剥离的省级 / 州级前缀，按长度从长到短匹配，避免「新疆」先吃掉「新疆维吾尔自治区」。 */
const ADMIN_PREFIXES = ['新疆维吾尔自治区', '伊犁哈萨克自治州', '伊犁州', '新疆'] as const;

export const SHORT_ADDRESS_MAX = 22;

function stripAdminPrefix(input: string): string {
  let text = input.trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefix of ADMIN_PREFIXES) {
      if (text.startsWith(prefix)) {
        text = text.slice(prefix.length).trim();
        changed = true;
        break;
      }
    }
  }
  return text;
}

/**
 * 简化地址用于展示。
 * @param input 原始地址（可能包含省/州前缀）
 * @param maxLength 最大展示长度，超出加省略号；默认 22
 */
export function shortAddress(input: string | null | undefined, maxLength: number = SHORT_ADDRESS_MAX): string {
  if (!input) return '';
  // 不做「市名去重」：第二个同名片段属于乡镇/路名，去掉会改变语义（用户已反馈会造成歧义）。
  const base = stripAdminPrefix(input);
  if (base.length <= maxLength) return base;
  return base.slice(0, Math.max(1, maxLength - 1)) + '…';
}
