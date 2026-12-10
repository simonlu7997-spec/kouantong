/**
 * @ktt/domain-shopping / domain / pickup-code —— 提货码生成。
 *
 * 8 位纯数字，服务端生成，唯一索引兜底。
 * 只用于提货核销，不含用户信息。
 */
import { randomBytes } from 'node:crypto';

/** 纯数字字符集：8 位数字，便于口头/短信传达。 */
const ALPHABET = '0123456789';
export const PICKUP_CODE_LENGTH = 8;

export function generatePickupCode(length: number = PICKUP_CODE_LENGTH): string {
  const bytes = randomBytes(length);
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += ALPHABET[(bytes[i] ?? 0) % ALPHABET.length];
  }
  return code;
}
