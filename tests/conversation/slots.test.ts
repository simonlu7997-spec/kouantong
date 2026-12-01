/**
 * tests/conversation/slots —— Task 26 日期归一化单测（中/俄/哈 + 推导 + 负例）。
 * 完全确定性：以固定「当前时刻」注入，覆盖 Asia/Shanghai 时区口径与跨日边界。
 */
import { describe, expect, it } from 'vitest';
import {
  KTT_TIMEZONE,
  addDaysIso,
  kttCalendarDate,
  missingRequiredSlots,
  normalizeSlots,
  resolveDateExpression,
  resolveNightCount,
} from '../../packages/domain-conversation/src/index.ts';

/** 2026-10-08T02:00:00Z → Asia/Shanghai 2026-10-08 10:00 */
const NOW = new Date('2026-10-08T02:00:00.000Z');
/** 2026-10-08T17:30:00Z → Asia/Shanghai 2026-10-09 01:30（跨日边界） */
const NOW_CROSS_DAY = new Date('2026-10-08T17:30:00.000Z');

describe('日期归一化：时区口径', () => {
  it('时区集中定义为 Asia/Shanghai（UTC+8）', () => {
    expect(KTT_TIMEZONE).toBe('Asia/Shanghai');
    expect(kttCalendarDate(NOW).iso).toBe('2026-10-08');
    expect(kttCalendarDate(NOW_CROSS_DAY).iso).toBe('2026-10-09');
  });

  it('addDaysIso 跨月/跨年正确', () => {
    expect(addDaysIso('2026-10-08', 2)).toBe('2026-10-10');
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysIso('2026-02-28', 1)).toBe('2026-03-01');
  });
});

describe('resolveDateExpression：中文', () => {
  it('相对表达', () => {
    expect(resolveDateExpression('今天', NOW)).toBe('2026-10-08');
    expect(resolveDateExpression('明天', NOW)).toBe('2026-10-09');
    expect(resolveDateExpression('后天', NOW)).toBe('2026-10-10');
    expect(resolveDateExpression('大后天', NOW)).toBe('2026-10-11');
    expect(resolveDateExpression('3天后', NOW)).toBe('2026-10-11');
  });

  it('绝对表达', () => {
    expect(resolveDateExpression('2026-10-10', NOW)).toBe('2026-10-10');
    expect(resolveDateExpression('2026/10/10', NOW)).toBe('2026-10-10');
    expect(resolveDateExpression('2026年10月10日', NOW)).toBe('2026-10-10');
    expect(resolveDateExpression('10月10号', NOW)).toBe('2026-10-10');
    expect(resolveDateExpression('10-10', NOW)).toBe('2026-10-10');
  });

  it('已过的月日顺延到次年', () => {
    expect(resolveDateExpression('10月5号', NOW)).toBe('2027-10-05');
  });
});

describe('resolveDateExpression：俄语 / 哈萨克语', () => {
  it('俄语', () => {
    expect(resolveDateExpression('сегодня', NOW)).toBe('2026-10-08');
    expect(resolveDateExpression('завтра', NOW)).toBe('2026-10-09');
    expect(resolveDateExpression('послезавтра', NOW)).toBe('2026-10-10');
  });

  it('哈萨克语', () => {
    expect(resolveDateExpression('бүгін', NOW)).toBe('2026-10-08');
    expect(resolveDateExpression('ертең', NOW)).toBe('2026-10-09');
    expect(resolveDateExpression('бүрсігүні', NOW)).toBe('2026-10-10');
  });
});

describe('resolveDateExpression：跨日边界与负例', () => {
  it('Asia/Shanghai 跨日边界以本地日期为准', () => {
    expect(resolveDateExpression('今天', NOW_CROSS_DAY)).toBe('2026-10-09');
    expect(resolveDateExpression('明天', NOW_CROSS_DAY)).toBe('2026-10-10');
  });

  it('无法识别的表达返回 null', () => {
    expect(resolveDateExpression('', NOW)).toBeNull();
    expect(resolveDateExpression('   ', NOW)).toBeNull();
    expect(resolveDateExpression('下个月吧', NOW)).toBeNull();
    expect(resolveDateExpression('看情况', NOW)).toBeNull();
  });
});

describe('resolveNightCount：时长推导', () => {
  it('中 / 英 / 俄 / 哈', () => {
    expect(resolveNightCount('住两晚')).toBe(2);
    expect(resolveNightCount('住3天')).toBe(3);
    expect(resolveNightCount('2 nights')).toBe(2);
    expect(resolveNightCount('на две ночи')).toBe(2);
    expect(resolveNightCount('екі түн')).toBe(2);
  });

  it('无法识别返回 null', () => {
    expect(resolveNightCount('很久')).toBeNull();
    expect(resolveNightCount('')).toBeNull();
  });
});

describe('normalizeSlots：住宿日期归一 + 推导', () => {
  it('自然语言入住日 → ISO', () => {
    expect(normalizeSlots('find_hotel', { checkIn: '明天' }, { now: NOW })).toEqual({
      checkIn: '2026-10-09',
    });
  });

  it('已有入住日 + 「住两晚」→ 推出退房日', () => {
    expect(normalizeSlots('find_hotel', { checkIn: '明天' }, { now: NOW, text: '找宾馆 住两晚' })).toEqual({
      checkIn: '2026-10-09',
      checkOut: '2026-10-11',
    });
  });

  it('退房日写成时长也能推导', () => {
    expect(normalizeSlots('find_hotel', { checkIn: '2026-10-10', checkOut: '住3天' }, { now: NOW })).toEqual({
      checkIn: '2026-10-10',
      checkOut: '2026-10-13',
    });
  });

  it('俄语 / 哈语推导', () => {
    expect(normalizeSlots('find_hotel', { checkIn: 'завтра' }, { now: NOW, text: 'на две ночи' })).toEqual({
      checkIn: '2026-10-09',
      checkOut: '2026-10-11',
    });
    expect(normalizeSlots('book_hotel', { checkIn: 'ертең', roomCount: 2 }, { now: NOW, text: 'екі түн' })).toEqual({
      checkIn: '2026-10-09',
      checkOut: '2026-10-11',
      roomCount: 2,
    });
  });

  it('无法归一 → 视为未填（不把原文塞进槽位），走澄清', () => {
    const slots = normalizeSlots('find_hotel', { checkIn: '下个月吧' }, { now: NOW });
    expect(slots).toEqual({});
    expect(missingRequiredSlots('find_hotel', slots)).toEqual(['checkIn', 'checkOut']);
  });

  it('非住宿意图不做日期归一（避免误伤 query 文本）', () => {
    expect(normalizeSlots('search_product', { query: '明天到货的配件' }, { now: NOW })).toEqual({
      query: '明天到货的配件',
    });
  });

  it('空值视为未填', () => {
    expect(normalizeSlots('find_hotel', { checkIn: '   ' }, { now: NOW })).toEqual({});
  });
});
