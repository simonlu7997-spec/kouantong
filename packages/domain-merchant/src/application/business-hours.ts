/**
 * @ktt/domain-merchant / application / business-hours —— 营业中判定（详情页 openNow）。
 *
 * 口径：
 *  - 业务时区固定 Asia/Shanghai（UTC+8，无夏令时），与 @ktt/contracts/common/time 一致。
 *  - 特殊营业日（merchant_special_hours）优先于周表（merchant_business_hours）。
 *  - 没有任何营业时间数据时返回 null（契约允许 unknown），不臆测。
 *  - 支持跨零点营业：close <= open 表示营业到次日；凌晨时段属于前一天那一行。
 */

export interface WeeklyHoursRow {
  weekday: number;
  openTime: string | null;
  closeTime: string | null;
  isClosed: boolean;
}

export interface SpecialHoursRow {
  date: string;
  isClosed: boolean;
  openTime: string | null;
  closeTime: string | null;
}

const KTT_OFFSET_MINUTES = 8 * 60;

function pad2(value: number): string {
  return value < 10 ? '0' + String(value) : String(value);
}

/** 当日窗口的「当天段」：不跨零点时是完整区间；跨零点时只覆盖 open 之后。 */
function inTodayWindow(now: string, open: string, close: string): boolean {
  if (close <= open) return now >= open;
  return now >= open && now < close;
}

/** 前一天跨零点窗口的「凌晨段」：close <= open 且当前时间早于 close。 */
function inOvernightTail(now: string, open: string, close: string): boolean {
  if (close > open) return false;
  return now < close;
}

export function computeOpenNowFromRows(input: {
  businessHours: readonly WeeklyHoursRow[];
  specialHours?: readonly SpecialHoursRow[];
  now: Date;
}): boolean | null {
  const shifted = new Date(input.now.getTime() + KTT_OFFSET_MINUTES * 60 * 1000);
  const weekday = shifted.getUTCDay();
  const hhmm = pad2(shifted.getUTCHours()) + ':' + pad2(shifted.getUTCMinutes());
  const iso =
    String(shifted.getUTCFullYear()) + '-' + pad2(shifted.getUTCMonth() + 1) + '-' + pad2(shifted.getUTCDate());
  const prevShifted = new Date(shifted.getTime() - 86_400_000);
  const prevIso =
    String(prevShifted.getUTCFullYear()) +
    '-' +
    pad2(prevShifted.getUTCMonth() + 1) +
    '-' +
    pad2(prevShifted.getUTCDate());

  const special = (input.specialHours ?? []).find((row) => row.date === iso);
  if (special) {
    if (special.isClosed) return false;
    if (!special.openTime || !special.closeTime) return null;
    if (inTodayWindow(hhmm, special.openTime, special.closeTime)) return true;
    return inOvernightTail(hhmm, special.openTime, special.closeTime);
  }

  const row = input.businessHours.find((item) => item.weekday === weekday);

  // ① 今天还在营业（含跨零点窗口的当天段）。
  if (row && !row.isClosed && row.openTime && row.closeTime) {
    if (inTodayWindow(hhmm, row.openTime, row.closeTime)) return true;
  }

  // ② 昨天开到现在（例如周五 10:00–02:00，周六 01:00 仍营业；哪怕周六固定休息）。
  const prevRow = input.businessHours.find((item) => item.weekday === (weekday + 6) % 7);
  if (prevRow && !prevRow.isClosed && prevRow.openTime && prevRow.closeTime) {
    if (inOvernightTail(hhmm, prevRow.openTime, prevRow.closeTime)) return true;
  }

  const prevSpecial = (input.specialHours ?? []).find((item) => item.date === prevIso);
  if (prevSpecial && !prevSpecial.isClosed && prevSpecial.openTime && prevSpecial.closeTime) {
    if (inOvernightTail(hhmm, prevSpecial.openTime, prevSpecial.closeTime)) return true;
  }

  // ③ 有周表数据才能断定「现在没营业」；否则保持 unknown。
  if (!row) return null;
  if (row.isClosed) return false;
  if (!row.openTime || !row.closeTime) return null;
  return false;
}
