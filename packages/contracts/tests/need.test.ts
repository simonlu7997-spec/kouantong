/**
 * Need v1 契约测试（Phase 0）。
 * 覆盖：四类判别式、版本、货币、时区、GCJ-02、handoff 敏感字段禁止。
 */
import { describe, expect, it } from 'vitest';
import {
  assertNeedVersion,
  buildHandoff,
  findForbiddenHandoffKeys,
  handoffSchema,
  needSchema,
  type DetectedLanguage,
  type Need,
  type NeedOf,
} from '../src/need/index.ts';

const base = {
  needId: '11111111-1111-4111-8111-111111111111',
  stage: 'draft' as const,
  source: 'chat' as const,
  localeHint: 'zh-CN' as const,
  detectedLanguages: ['zh'] as DetectedLanguage[],
  timeZone: 'Asia/Shanghai',
  version: 1,
  createdAt: '2026-11-06T06:00:00.000Z',
};

const discover: NeedOf<'discover'> = { ...base, kind: 'discover', query: '火锅', category: 'restaurant', partySize: 6 };
const purchase: NeedOf<'purchase'> = { ...base, kind: 'purchase', query: '雪地靴 36 码', budgetMax: { amountMinor: 30000, currency: 'CNY' } };
const stay: NeedOf<'stay'> = {
  ...base,
  kind: 'stay',
  checkIn: '2026-11-07',
  checkOut: '2026-11-09',
  guests: 2,
  rooms: 1,
};
const ride: NeedOf<'ride'> = {
  ...base,
  kind: 'ride',
  origin: { text: '霍尔果斯口岸', point: { lat: 44.2186, lng: 80.4152, crs: 'GCJ-02' } },
  destination: { text: '霍尔果斯火车站' },
  passengers: 2,
  contactPolicy: 'reveal_once_after_driver_contact',
};

describe('Need 判别式契约', () => {
  it('四类 Need 均可解析', () => {
    const all: Need[] = [discover, purchase, stay, ride];
    for (const need of all) {
      expect(needSchema.parse(need).kind).toBe(need.kind);
    }
  });

  it('把 ride 载荷当成 purchase 会被拒绝', () => {
    const bad = { ...ride, kind: 'purchase' };
    expect(needSchema.safeParse(bad).success).toBe(false);
  });

  it('purchase 的 query 必填', () => {
    expect(needSchema.safeParse({ ...purchase, query: '' }).success).toBe(false);
  });

  it('version 必须 >= 1', () => {
    expect(needSchema.safeParse({ ...purchase, version: 0 }).success).toBe(false);
  });

  it('timeZone 必填', () => {
    const { timeZone: _omit, ...withoutTz } = purchase as Record<string, unknown>;
    expect(needSchema.safeParse(withoutTz).success).toBe(false);
  });

  it('金额必须带币种且为整数最小单位', () => {
    expect(needSchema.safeParse({ ...purchase, budgetMax: { amountMinor: 1000 } }).success).toBe(false);
    expect(needSchema.safeParse({ ...purchase, budgetMax: { amountMinor: 10.5, currency: 'CNY' } }).success).toBe(false);
  });

  it('坐标必须声明 GCJ-02', () => {
    const badRide = {
      ...ride,
      origin: { text: '口岸', point: { lat: 44.2, lng: 80.4, crs: 'WGS84' } },
    };
    expect(needSchema.safeParse(badRide).success).toBe(false);
  });

  it('ride 以地名为准：文本必填、坐标可选', () => {
    expect(needSchema.safeParse({ ...ride, origin: { text: '' } }).success).toBe(false);
    const noPoint = { ...ride, origin: { text: '口岸' } };
    expect(needSchema.safeParse(noPoint).success).toBe(true);
  });

  it('stay 退房必须晚于入住', () => {
    expect(needSchema.safeParse({ ...stay, checkOut: stay.checkIn }).success).toBe(false);
  });
});

describe('Handoff 契约', () => {
  it('purchase → /shop，只带商品描述', () => {
    expect(buildHandoff(purchase)).toEqual({ kind: 'purchase', path: '/shop', query: { query: '雪地靴 36 码' } });
  });

  it('ride → /ride，只带地名，不带坐标', () => {
    const handoff = buildHandoff(ride);
    expect(handoff).toEqual({ kind: 'ride', path: '/ride', query: { origin: '霍尔果斯口岸', destination: '霍尔果斯火车站', passengers: '2' } });
    expect(JSON.stringify(handoff)).not.toContain('44.2186');
  });

  it('stay → /stay，带日期与人数', () => {
    const handoff = buildHandoff(stay);
    expect(handoff.path).toBe('/stay');
    expect(handoff.query).toMatchObject({ checkIn: '2026-11-07', checkOut: '2026-11-09', guests: '2', rooms: '1' });
  });

  it('discover → /stay，带类目与人数', () => {
    const handoff = buildHandoff(discover);
    expect(handoff.query).toMatchObject({ query: '火锅', category: 'restaurant', partySize: '6' });
  });

  it('handoff 拒绝额外敏感键（strict）', () => {
    const bad = { kind: 'purchase', path: '/shop', query: { query: '雪地靴', phone: '13800000000' } };
    expect(handoffSchema.safeParse(bad).success).toBe(false);
  });

  it('敏感键检测覆盖大小写', () => {
    expect(findForbiddenHandoffKeys({ Query: 'x', Phone: '138', LAT: '44' })).toEqual(['Phone', 'LAT']);
  });

  it('乐观锁：版本不一致时抛错', () => {
    expect(() => assertNeedVersion(purchase, 1)).not.toThrow();
    expect(() => assertNeedVersion(purchase, 2)).toThrow(/版本冲突/);
  });
});
