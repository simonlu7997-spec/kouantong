/**
 * @ktt/domain-stay / domain / inventory-template —— 房态批量模板计算（P2-05）。
 * 周末 = 周六/周日；只生成计划，不写库。应用与撤销由调用方在同一事务里完成。
 */
import { KttError } from '@ktt/contracts';
import { isValidDateString } from './dates.ts';

export interface InventoryTemplateInput {
  from: string;
  to: string;
  totalRooms: number;
  availableRooms: number;
  weekdayPriceFen: number;
  weekendPriceFen: number;
}

export interface InventoryTemplateRow {
  date: string;
  isWeekend: boolean;
  totalRooms: number;
  availableRooms: number;
  priceFen: number;
}

function parseUtc(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
}

export function buildInventoryTemplate(input: InventoryTemplateInput): InventoryTemplateRow[] {
  if (!isValidDateString(input.from) || !isValidDateString(input.to)) {
    throw new KttError('KTT_1000', '日期格式必须为 YYYY-MM-DD', { from: input.from, to: input.to });
  }
  if (input.to < input.from) throw new KttError('KTT_1000', '结束日期必须不早于开始日期');
  for (const [key, value] of [
    ['totalRooms', input.totalRooms],
    ['availableRooms', input.availableRooms],
  ] as const) {
    if (!Number.isInteger(value) || value < 0) {
      throw new KttError('KTT_1000', '房量必须为非负整数', { key, value });
    }
  }
  if (input.availableRooms > input.totalRooms) {
    throw new KttError('KTT_1000', '可售房量不能大于总房量');
  }
  for (const [key, value] of [
    ['weekdayPriceFen', input.weekdayPriceFen],
    ['weekendPriceFen', input.weekendPriceFen],
  ] as const) {
    if (!Number.isInteger(value) || value < 0) {
      throw new KttError('KTT_1000', '价格必须为非负整数分', { key, value });
    }
  }

  const start = parseUtc(input.from);
  const end = parseUtc(input.to);
  const days = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
  if (days < 1) throw new KttError('KTT_1000', '日期区间无效');
  if (days > 31) throw new KttError('KTT_1000', '单次批量维护不超过 31 天', { days });

  const rows: InventoryTemplateRow[] = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = new Date(start.getTime() + offset * 86400000);
    const weekday = date.getUTCDay();
    const isWeekend = weekday === 0 || weekday === 6;
    rows.push({
      date: date.toISOString().slice(0, 10),
      isWeekend,
      totalRooms: input.totalRooms,
      availableRooms: input.availableRooms,
      priceFen: isWeekend ? input.weekendPriceFen : input.weekdayPriceFen,
    });
  }
  return rows;
}
