/**
 * @ktt/domain-stay / domain / dates —— 住宿日期区间（ARCH_SPEC §7.1：日期为 YYYY-MM-DD）
 */
import { KttError, formatKttDate } from '@ktt/contracts';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDateString(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function formatDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

function utcOf(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
}

/** 入住日 .. 退房日前一天，逐晚列出（不含退房日）。 */
export function enumerateNights(checkIn: string, checkOut: string): string[] {
  if (!isValidDateString(checkIn) || !isValidDateString(checkOut)) {
    throw new KttError('KTT_1000', '日期格式必须为 YYYY-MM-DD', { checkIn, checkOut });
  }
  const start = utcOf(checkIn);
  const end = utcOf(checkOut);
  const nights = Math.round((end.getTime() - start.getTime()) / 86400000);
  if (nights <= 0) throw new KttError('KTT_1000', '退房日期必须晚于入住日期', { checkIn, checkOut });
  if (nights > 31) throw new KttError('KTT_1000', '单次预订不超过 31 晚', { nights });
  const result: string[] = [];
  for (let offset = 0; offset < nights; offset += 1) {
    result.push(formatDate(new Date(start.getTime() + offset * 86400000)));
  }
  return result;
}

export function nightsBetween(checkIn: string, checkOut: string): number {
  return enumerateNights(checkIn, checkOut).length;
}

/**
 * 生成订单号：HT + yyyymmdd + 8 位随机十六进制。
 * 日期段按业务时区 Asia/Shanghai 计算（审查 P3-1），避免北京时间凌晨落到前一天。
 */
export function generateOrderNo(now: Date, randomHex: string): string {
  const stamp = formatKttDate(now).replace(/-/g, '');
  return 'HT' + stamp + randomHex.toUpperCase();
}
