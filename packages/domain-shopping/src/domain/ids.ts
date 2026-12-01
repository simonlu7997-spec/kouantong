/**
 * @ktt/domain-shopping / domain / ids —— 业务单号生成（与住宿订单 HT 前缀并列）。
 * 单号可读且携带日期；随机段由 IdGeneratorPort 提供，保证唯一性。
 * 日期段按业务时区 Asia/Shanghai 计算（审查 P3-1）。
 */
import { formatKttDate } from '@ktt/contracts';

export function generateBusinessNo(prefix: string, at: Date, randomHex: string): string {
  const stamp = formatKttDate(at).replace(/-/g, '');
  return prefix + stamp + randomHex.replace(/[^0-9a-fA-F]/g, '').slice(0, 8).toUpperCase();
}

export function generateRequestNo(at: Date, id: string): string {
  return generateBusinessNo('SR', at, id);
}

export function generateShoppingOrderNo(at: Date, id: string): string {
  return generateBusinessNo('SP', at, id);
}
