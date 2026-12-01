/**
 * @ktt/domain-analytics / domain / privacy —— 埋点隐私净化（ARCH_SPEC §2.4：不得上报敏感信息）。
 *
 * 规则：
 * - 递归移除敏感键（手机号/证件/密码/令牌/邮箱/地址/支付卡等）；
 * - 字符串值中的手机号/证件号形态一律脱敏为 [redacted]；
 * - properties 必须是对象且序列化后不超过 PROPERTIES_MAX_BYTES，否则整条事件按 rejected 处理。
 */
import { PROPERTIES_MAX_BYTES } from './event-names.ts';

const SENSITIVE_KEY =
  /(phone|mobile|tel|contact|idcard|id_card|passport|password|passwd|token|secret|email|address|realname|real_name|fullname|full_name|bankcard|bank_card|cvv|ssn|transcript|message|text|latitude|longitude|lat|lng|origin|destination)/i;
const ID_LIKE = /\b\d{15,18}[0-9Xx]\b/g;
const DIGIT_RUN = /[+(]?\d[\d\s().-]{7,}\d/g;

function redactString(input: string): string {
  return input
    .replace(ID_LIKE, '[redacted]')
    .replace(DIGIT_RUN, (match) => (match.replace(/\D/g, '').length >= 9 ? '[redacted]' : match));
}

function walk(value: unknown, depth: number): unknown {
  if (depth > 6) return null;
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => walk(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) continue;
      out[key] = walk(item, depth + 1);
    }
    return out;
  }
  return undefined;
}

export type SanitizeResult = { ok: true; value: Record<string, unknown> } | { ok: false; reason: string };

export function sanitizeProperties(input: unknown): SanitizeResult {
  if (input === undefined || input === null) return { ok: true, value: {} };
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, reason: 'properties_must_be_object' };
  const sanitized = walk(input, 0);
  if (sanitized === null || typeof sanitized !== 'object' || Array.isArray(sanitized)) {
    return { ok: false, reason: 'properties_not_serializable' };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(sanitized);
  } catch {
    return { ok: false, reason: 'properties_not_serializable' };
  }
  if (serialized.length > PROPERTIES_MAX_BYTES) return { ok: false, reason: 'properties_too_large' };
  return { ok: true, value: sanitized as Record<string, unknown> };
}
