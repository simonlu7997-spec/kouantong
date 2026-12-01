import { describe, expect, it } from 'vitest';
import { HotelOrderService } from '../src/application/hotel-order-service.ts';
import type { InventoryService } from '../src/application/inventory-service.ts';
import type { HotelOrderRecord } from '../src/ports/index.ts';

function order(overrides: Partial<HotelOrderRecord> = {}): HotelOrderRecord {
  return {
    id: 'order-1',
    orderNo: 'HT20261117001',
    visitorId: 'v-1',
    merchantId: 'm-1',
    roomTypeId: 'rt-1',
    checkInDate: '2026-11-10',
    checkOutDate: '2026-11-12',
    guestCount: 2,
    roomCount: 1,
    nightlyPriceFen: 50000,
    roomAmountFen: 100000,
    depositFen: 0,
    commissionRate: 0.1,
    commissionFen: 10000,
    totalPayableFen: 100000,
    priceSnapshot: null,
    status: 'checked_in',
    holdExpiresAt: null,
    contactName: null,
    contactPhoneCiphertext: null,
    specialRequests: null,
    ratePlanId: null,
    paymentMode: 'online_split',
    source: 'self',
    offerSnapshot: null,
    cancellationPolicySnapshot: null,
    arrivalTime: null,
    confirmedAt: null,
    checkedOutAt: null,
    merchantConfirmationExpiresAt: null,
    amountDueAtHotelFen: 0,
    version: 2,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    ...overrides,
  };
}

describe('HotelOrderService 自动完成', () => {
  it('离店日已过的 checked_in 订单转为 completed 并写审计', async () => {
    const captured: { audit?: Record<string, unknown>; patch?: Record<string, unknown> } = {};
    const service = new HotelOrderService({
      orders: {
        create: async () => order(),
        findById: async () => order(),
        findByOrderNo: async () => order(),
        list: async () => ({ items: [], nextCursor: null }),
        updateStatusOptimistic: async (input) => {
          captured.patch = { ...(input.patch ?? {}), status: input.status };
          return { ...order(), status: 'completed', checkedOutAt: input.patch?.checkedOutAt ?? null };
        },
        claimExpired: async () => [],
        listCheckedInPastCheckout: async () => [order()],
      },
      inventory: {} as unknown as InventoryService,
      roomTypes: {
        listByMerchant: async () => [],
        findById: async () => null,
        create: async () => { throw new Error('unused'); },
        setStatus: async () => null,
        upsertTranslations: async () => undefined,
      },
      jobs: { enqueue: async () => undefined } as never,
      audit: {
        append: async (entry) => {
          captured.audit = entry as unknown as Record<string, unknown>;
        },
      },
      clock: { now: () => new Date('2026-11-17T00:00:00Z') },
      ids: { next: () => 'abcdef1234567890' },
    });

    const count = await service.autoCompleteDueOrders();
    expect(count).toBe(1);
    expect(captured.patch?.status).toBe('completed');
    expect((captured.patch?.checkedOutAt as Date).toISOString()).toBe('2026-11-12T12:00:00.000Z');
    expect(captured.audit?.action).toBe('hotel_order.auto_complete');
  });
});
