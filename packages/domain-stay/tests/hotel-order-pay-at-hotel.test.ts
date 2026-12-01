import { describe, expect, it } from 'vitest';
import { HotelOrderService } from '../src/application/hotel-order-service.ts';
import type { InventoryService } from '../src/application/inventory-service.ts';
import type {
  HotelOrderCreateInput,
  HotelOrderRecord,
  RatePlanRecord,
  RoomTypeRecord,
} from '../src/ports/index.ts';

const roomType: RoomTypeRecord = {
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
  translations: [],
};

function plan(overrides: Partial<RatePlanRecord> = {}): RatePlanRecord {
  return {
    id: 'rp-pay-hotel',
    merchantId: 'm-1',
    roomTypeId: 'rt-1',
    code: 'PAY_AT_HOTEL',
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
    translations: [{ locale: 'zh-CN', name: '到店现付', cancellationSummary: null }],
    ...overrides,
  };
}

function build(options: { plan?: RatePlanRecord; captured: { input?: HotelOrderCreateInput; job?: { jobType: string; runAt: Date } } }) {
  const created = (input: HotelOrderCreateInput): HotelOrderRecord => ({
    id: 'order-1',
    orderNo: input.orderNo,
    visitorId: input.visitorId,
    merchantId: input.merchantId,
    roomTypeId: input.roomTypeId,
    checkInDate: input.checkInDate,
    checkOutDate: input.checkOutDate,
    guestCount: input.guestCount,
    roomCount: input.roomCount,
    nightlyPriceFen: input.nightlyPriceFen,
    roomAmountFen: input.roomAmountFen,
    depositFen: input.depositFen,
    commissionRate: input.commissionRate,
    commissionFen: input.commissionFen,
    totalPayableFen: input.totalPayableFen,
    priceSnapshot: input.priceSnapshot ?? null,
    status: input.status,
    holdExpiresAt: input.holdExpiresAt,
    contactName: input.contactName,
    contactPhoneCiphertext: input.contactPhoneCiphertext,
    specialRequests: input.specialRequests,
    ratePlanId: input.ratePlanId ?? null,
    paymentMode: input.paymentMode ?? null,
    source: input.source ?? 'legacy',
    offerSnapshot: input.offerSnapshot ?? null,
    cancellationPolicySnapshot: input.cancellationPolicySnapshot ?? null,
    arrivalTime: input.arrivalTime ?? null,
    confirmedAt: null,
    checkedOutAt: null,
    merchantConfirmationExpiresAt: input.merchantConfirmationExpiresAt ?? null,
    amountDueAtHotelFen: input.amountDueAtHotelFen ?? 0,
    version: 1,
    createdAt: new Date('2026-11-17T00:00:00Z'),
    updatedAt: new Date('2026-11-17T00:00:00Z'),
  });

  return new HotelOrderService({
    orders: {
      create: async (input) => {
        options.captured.input = input;
        return created(input);
      },
      findById: async () => null,
      findByOrderNo: async () => null,
      list: async () => ({ items: [], nextCursor: null }),
      updateStatusOptimistic: async () => null,
      claimExpired: async () => [],
      listCheckedInPastCheckout: async () => [],
    },
    inventory: {
      listRange: async () => [
        {
          roomTypeId: 'rt-1',
          inventoryDate: '2026-12-01',
          totalRooms: 10,
          availableRooms: 5,
          heldRooms: 0,
          priceFen: 50000,
          version: 1,
          updatedAt: new Date('2026-11-01T00:00:00Z'),
          closed: false,
        },
        {
          roomTypeId: 'rt-1',
          inventoryDate: '2026-12-02',
          totalRooms: 10,
          availableRooms: 5,
          heldRooms: 0,
          priceFen: 50000,
          version: 1,
          updatedAt: new Date('2026-11-01T00:00:00Z'),
          closed: false,
        },
      ],
      hold: async () => undefined,
      release: async () => 0,
      confirmSale: async () => 0,
    } as unknown as InventoryService,
    roomTypes: {
      listByMerchant: async () => [roomType],
      findById: async () => roomType,
      create: async () => roomType,
      setStatus: async () => null,
      upsertTranslations: async () => undefined,
    },
    ratePlans: {
      listByMerchant: async () => [options.plan ?? plan()],
      listByRoomType: async () => [options.plan ?? plan()],
      findById: async () => options.plan ?? plan(),
      create: async () => plan(),
      update: async () => null,
      archiveByRoomType: async () => 0,
      listPrices: async () => [],
      upsertPrices: async () => [],
    },
    jobs: {
      enqueue: async (job: { jobType: string; runAt: Date }) => {
        options.captured.job = { jobType: job.jobType, runAt: job.runAt };
      },
    } as never,
    audit: { append: async () => undefined },
    clock: { now: () => new Date('2026-11-17T00:00:00Z') },
    ids: { next: () => 'abcdef1234567890' },
  });
}

describe('HotelOrderService 到店现付', () => {
  it('建单进入待商家确认，不产生支付窗口，记录到店应付', async () => {
    const captured: { input?: HotelOrderCreateInput; job?: { jobType: string; runAt: Date } } = {};
    const service = build({ captured });
    await service.createOrder({
      visitorId: 'v-1',
      roomTypeId: 'rt-1',
      ratePlanId: 'rp-pay-hotel',
      checkIn: '2026-12-01',
      checkOut: '2026-12-03',
      guestCount: 2,
      roomCount: 1,
    });

    expect(captured.input?.status).toBe('pending_merchant_confirmation');
    expect(captured.input?.holdExpiresAt).toBeNull();
    expect(captured.input?.amountDueAtHotelFen).toBe(100000);
    expect(captured.input?.paymentMode).toBe('pay_at_hotel');
    expect(captured.input?.ratePlanId).toBe('rp-pay-hotel');
    expect(captured.input?.merchantConfirmationExpiresAt?.toISOString()).toBe('2026-11-17T02:00:00.000Z');
    expect(captured.job?.jobType).toBe('hotel_order_confirm_expire');
    expect(captured.job?.runAt.toISOString()).toBe('2026-11-17T02:00:00.000Z');
    const snapshot = captured.input?.offerSnapshot as { paymentMode?: string; rulesVersion?: string };
    expect(snapshot.paymentMode).toBe('pay_at_hotel');
    expect(snapshot.rulesVersion).toBe('v2-2026-11-17');
  });

  it('在线方案仍走 15 分钟支付窗口', async () => {
    const captured: { input?: HotelOrderCreateInput; job?: { jobType: string; runAt: Date } } = {};
    const service = build({ captured, plan: plan({ id: 'rp-online', paymentMode: 'online_split' }) });
    await service.createOrder({
      visitorId: 'v-1',
      roomTypeId: 'rt-1',
      ratePlanId: 'rp-online',
      checkIn: '2026-12-01',
      checkOut: '2026-12-03',
      guestCount: 2,
      roomCount: 1,
    });

    expect(captured.input?.status).toBe('pending_payment');
    expect(captured.input?.amountDueAtHotelFen).toBe(0);
    expect(captured.input?.holdExpiresAt?.toISOString()).toBe('2026-11-17T00:15:00.000Z');
    expect(captured.job?.jobType).toBe('hotel_order_expire');
  });
});
