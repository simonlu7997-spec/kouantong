/**
 * 房态批量编辑的日期区间展开（ARCH_SPEC §7.4 PUT /merchant/hotel/inventory 最多 31 天）。
 * 纯函数，便于单测；不引入 dayjs 依赖，直接使用 UTC 日期算术避免时区漂移。
 */
export function enumerateDates(from: string, to: string, max = 31): string[] {
  const start = parseIsoDate(from);
  const end = parseIsoDate(to);
  if (end.getTime() < start.getTime()) {
    throw new Error('结束日期不能早于开始日期');
  }
  const out: string[] = [];
  for (let cursor = start.getTime(); cursor <= end.getTime(); cursor += 86_400_000) {
    out.push(formatIsoDate(new Date(cursor)));
    if (out.length > max) throw new Error('日期区间最多 ' + String(max) + ' 天');
  }
  return out;
}

export function parseIsoDate(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error('日期格式必须为 YYYY-MM-DD');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error('非法日期：' + value);
  }
  return date;
}

export function formatIsoDate(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

/** 取今天（本地时区）的 YYYY-MM-DD，作为房态编辑默认起点。 */
export function todayIso(): string {
  const now = new Date();
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}
