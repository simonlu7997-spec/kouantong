/**
 * @ktt/contracts / common / time —— 全项目统一的业务时区（Asia/Shanghai）日期口径。
 *
 * 冻结基线 ARCH_SPEC §7.1 规定业务日期为 YYYY-MM-DD；口岸业务所在地与部署时区为
 * Asia/Shanghai（UTC+8，中国自 1991 年起无夏令时，固定 +08:00）。凡是「今天」这类
 * 业务日历日期（编号/单号日期段、相对日期解析等）都必须按该时区计算，否则北京时间
 * 00:00–07:59 生成的单号会落到前一天（审查 P3-1）。
 *
 * 单一事实来源：时区常量与换算集中在此，其余模块不得再硬编码 'Asia/Shanghai' 或 +8。
 */

/** 全项目统一的业务时区。 */
export const KTT_TIMEZONE = 'Asia/Shanghai';
/** Asia/Shanghai 相对 UTC 的固定偏移（分钟）。 */
export const KTT_UTC_OFFSET_MINUTES = 8 * 60;

export interface KttCalendarDate {
  year: number;
  month: number;
  day: number;
  iso: string;
}

function pad2(value: number): string {
  return value < 10 ? '0' + String(value) : String(value);
}

function formatIso(year: number, month: number, day: number): string {
  return String(year) + '-' + pad2(month) + '-' + pad2(day);
}

/** 某一时刻在 KTT 时区下的日历日期（年 / 月 / 日 + ISO）。 */
export function kttCalendarDate(now: Date): KttCalendarDate {
  const shifted = new Date(now.getTime() + KTT_UTC_OFFSET_MINUTES * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  return { year, month, day, iso: formatIso(year, month, day) };
}

/** 某一时刻在 KTT 时区下的 YYYY-MM-DD 日期串（用于编号日期段等）。 */
export function formatKttDate(now: Date): string {
  return kttCalendarDate(now).iso;
}
