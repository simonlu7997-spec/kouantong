import { describe, expect, it } from 'vitest';
import { OfferService } from '../src/application/offer-service.ts';
import type {
  InventoryRecord,
  RatePlanRecord,
  RoomTypeRecord,
} from '../src/ports/index.ts';

function roomType(overrides: Partial<RoomTypeRecord> = {}): RoomTypeRecord {
  return {
    id: 'rt-1',
    merchantId: 'm-1',
    code: 'DELUXE',
    nameZh: '豪华双床房',
    capacity: 2,
    bedType: 'twin',
    bedCount: null,
    basePriceFen: 50000,
    depositFen: 0,
    attributes: {},
    status: 'active',
    version: 1,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    translations: [
      { locale: 'zh-CN', name: '豪华双床房', description: null },
      { locale: 'ru-RU', name: 'Делюкс', description: null },
    ],
    ...overrides,
  };
}

function plan(overrides: Partial<RatePlanRecord> = {}): RatePlanRecord {
  return {
    id: 'rp-standard',
    merchantId: 'm-1',
    roomTypeId: 'rt-1',
    code: 'STANDARD',
    status: 'active',
    mealType: 'none',
    breakfastCount: 0,
    cancellationPolicyCode: 'manual_review',
    paymentMode: 'pay_at_hotel',
    priceAdjustmentFen: 0,
    minNights: 1,
    maxNights: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    translations: [{ locale: 'zh-CN', name: '标准价', cancellationSummary: null }],
    ...overrides,
  };
}

function inventory(date: string, overrides: Partial<InventoryRecord> = {}): InventoryRecord {
  return {
    roomTypeId: 'rt-1',
    inventoryDate: date,
    totalRooms: 10,
    availableRooms: 5,
    heldRooms: 0,
    priceFen: 50000,
    version: 1,
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    closed: false,
    ...overrides,
  };
}

function service(input: {
  roomTypes?: RoomTypeRecord[];
  plans?: RatePlanRecord[];
  rows?: InventoryRecord[];
}): OfferService {
  return new OfferService({
    roomTypes: {
      listByMerchant: async () => input.roomTypes ?? [roomType()],
      findById: async () => null,
      create: async () => roomType(),
      setStatus: async () => null,
      upsertTranslations: async () => undefined,
    },
    ratePlans: {
      listByMerchant: async () => input.plans ?? [plan()],
      listByRoomType: async () => input.plans ?? [plan()],
      findById: async () => null,
      create: async () => plan(),
      update: async () => null,
      archiveByRoomType: async () => 0,
      listPrices: async () => [],
      upsertPrices: async () => [],
    },
    inventory: {
      listRange: async () => input.rows ?? [inventory('2026-12-01'), inventory('2026-12-02')],
      upsertDays: async () => ({ ok: true, rows: [] }),
      hold: async () => ({ ok: true, rows: [] }),
      release: async () => 0,
      confirmSale: async () => 0,
    },
    clock: { now: () => new Date('2026-11-17T00:00:00Z') },
  });
}

describe('OfferService', () => {
  it('按逐晚价聚合总价，并乘房间数', async () => {
    const offers = await service({}).listOffers({
      merchantId: 'm-1',
      checkIn: '2026-12-01',
      checkOut: '2026-12-03',
      roomCount: 2,
      guestCount: 3,
      locale: 'zh-CN',
    });
    expect(offers).toHaveLength(1);
    expect(offers[0]?.nights).toBe(2);
    expect(offers[0]?.roomAmountFen).toBe(50000 * 2 * 2);
    expect(offers[0]?.totalFen).toBe(200000);
  });

  it('方案调整价参与逐晚价', async () => {
    const offers = await service({ plans: [plan({ priceAdjustmentFen: 8000, mealType: 'breakfast', breakfastCount: 2 })] }).listOffers({
      merchantId: 'm-1',
      checkIn: '2026-12-01',
      checkOut: '2026-12-03',
      roomCount: 1,
      guestCount: 2,
      locale: 'zh-CN',
    });
    expect(offers[0]?.nightly[0]?.priceFen).toBe(58000);
    expect(offers[0]?.totalFen).toBe(116000);
    expect(offers[0]?.mealType).toBe('breakfast');
  });

  it('任一晚停售或余量不足则整方案不可售', async () => {
    const rows = [inventory('2026-12-01'), inventory('2026-12-02', { closed: true })];
    const offers = await service({ rows }).listOffers({
      merchantId: 'm-1',
      checkIn: '2026-12-01',
      checkOut: '2026-12-03',
      roomCount: 1,
      guestCount: 1,
      locale: 'zh-CN',
    });
    expect(offers).toHaveLength(0);

    const short = [inventory('2026-12-01'), inventory('2026-12-02', { availableRooms: 0 })];
    const none = await service({ rows: short }).listOffers({
      merchantId: 'm-1',
      checkIn: '2026-12-01',
      checkOut: '2026-12-03',
      roomCount: 1,
      guestCount: 1,
      locale: 'zh-CN',
    });
    expect(none).toHaveLength(0);
  });

  it('晚数不满足方案 min/max 时跳过', async () => {
    const twoNights = service({ plans: [plan({ minNights: 3 })] });
    expect(
      await twoNights.listOffers({
        merchantId: 'm-1',
        checkIn: '2026-12-01',
        checkOut: '2026-12-03',
        roomCount: 1,
        guestCount: 1,
        locale: 'zh-CN',
      }),
    ).toHaveLength(0);

    const maxOne = service({ plans: [plan({ maxNights: 1 })] });
    expect(
      await maxOne.listOffers({
        merchantId: 'm-1',
        checkIn: '2026-12-01',
        checkOut: '2026-12-03',
        roomCount: 1,
        guestCount: 1,
        locale: 'zh-CN',
      }),
    ).toHaveLength(0);
  });

  it('按语言回退方案名与房型名', async () => {
    const offers = await service({}).listOffers({
      merchantId: 'm-1',
      checkIn: '2026-12-01',
      checkOut: '2026-12-02',
      roomCount: 1,
      guestCount: 1,
      locale: 'kk-KZ',
    });
    expect(offers[0]?.ratePlanName).toBe('标准价');
    expect(offers[0]?.roomTypeName).toBe('豪华双床房');
  });

  it('多人超出容量时不出售该房型', async () => {
    const offers = await service({}).listOffers({
      merchantId: 'm-1',
      checkIn: '2026-12-01',
      checkOut: '2026-12-02',
      roomCount: 1,
      guestCount: 5,
      locale: 'zh-CN',
    });
    expect(offers).toHaveLength(0);
  });
});
