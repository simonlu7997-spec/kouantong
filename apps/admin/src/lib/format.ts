/** 分 → 元展示（金额一律以整数分存储，禁止浮点参与计算）。 */
export function formatFen(fen: number | null | undefined): string {
  if (fen === null || fen === undefined) return '—';
  return '¥' + (fen / 100).toFixed(2);
}

/**
 * 时间渲染：把后端返回的 ISO（UTC）按业务时区展示。
 *
 * 旧实现只做字符串处理（replace('T',' ') + 去掉 Z + 截前 19 位），
 * 等于把 UTC 直接当本地时间显示 —— 与东八区差 8 小时，
 * 后台「创建时间」看起来就是错的。
 *
 * 固定 Asia/Shanghai 而不是跟随浏览器时区：同一笔订单在任何机器上
 * 都应显示同一个业务时间，避免远程/出差时看到不同结果。
 */
const ADMIN_TIME_ZONE = 'Asia/Shanghai';

const adminDateTimeFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: ADMIN_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    // 非标准时间串（缺时区信息的历史数据）原样返回，避免界面出现 Invalid Date
    return value;
  }
  const parts = adminDateTimeFormatter.formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}:${pick('second')}`;
}
