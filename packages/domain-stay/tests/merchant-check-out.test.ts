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
    checkInDate: '2026-12-01',
    checkOutDate: '2026-12-03',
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
    ratePlanId: 'rp-1',
    paymentMode: 'online_split',
    source: 'self',
    offerSnapshot: null,
    cancellationPolicySnapshot: null,
    arrivalTime: null,
    confirmedAt: null,
    checkedOutAt: null,
    merchantConfirmationExpiresAt: null,
    amountDueAtHotelFen: 0,
    version: 3,
    createdAt: new Date('2026-11-17T00:00:00Z'),
    updatedAt: new Date('2026-11-17T00:00:00Z'),
    ...overrides,
  };
}

function build(current: HotelOrderRecord, captured: { patch?: Record<string, unknown>; audit?: Record<string, unknown> }) {
  return new HotelOrderService({
    orders: {
      create: async () => current,
      findById: async () => current,
      findByOrderNo: async () => current,
      list: async () => ({ items: [], nextCursor: null }),
      updateStatusOptimistic: async (input) => {
        captured.patch = { ...(input.patch ?? {}), status: input.status, from: input.fromStatuses.join(',') };
        return { ...current, status: input.status, checkedOutAt: input.patch?.checkedOutAt ?? current.checkedOutAt, version: current.version + 1 };
      },
      claimExpired: async () => [],
      listCheckedInPastCheckout: async () => [],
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
    clock: { now: () => new Date('2026-11-17T12:00:00Z') },
    ids: { next: () => 'abcdef1234567890' },
  });
}

describe('HotelOrderService 商家离店', () => {
  it('checked_in -> completed，记录离店时间与押金处理，写审计', async () => {
    const captured: { patch?: Record<string, unknown>; audit?: Record<string, unknown> } = {};
    const service = build(order(), captured);
    const updated = await service.merchantCheckOut({
      merchantId: 'm-1',
      orderId: 'order-1',
      checkedOutAt: '2026-12-03T05:30:00.000Z',
      depositDisposition: 'refunded_offline',
      actorId: 'staff-1',
      requestId: 'req-1',
      ipHash: null,
    });

    expect(updated.status).toBe('completed');
    expect(captured.patch?.status).toBe('completed');
    expect(captured.patch?.from).toBe('checked_in');
    expect((captured.patch?.checkedOutAt as Date).toISOString()).toBe('2026-12-03T05:30:00.000Z');
    expect(captured.audit?.action).toBe('merchant.hotel_order.check_out');
    const after = captured.audit?.afterData as { depositDisposition?: string };
    expect(after.depositDisposition).toBe('refunded_offline');
  });

  it('已完成订单重复离店幂等返回，不再改状态', async () => {
    const captured: { patch?: Record<string, unknown> } = {};
    const service = build(order({ status: 'completed' }), captured);
    const result = await service.merchantCheckOut({
      merchantId: 'm-1',
      orderId: 'order-1',
      depositDisposition: 'none',
      actorId: 'staff-1',
      requestId: null,
      ipHash: null,
    });
    expect(result.status).toBe('completed');
    expect(captured.patch).toBeUndefined();
  });

  it('未入住订单不能直接离店', async () => {
    const service = build(order({ status: 'merchant_confirmed' }), {});
    await expect(
      service.merchantCheckOut({
        merchantId: 'm-1',
        orderId: 'order-1',
        depositDisposition: 'none',
        actorId: 'staff-1',
        requestId: null,
        ipHash: null,
      }),
    ).rejects.toThrow(/订单状态/);
  });
});
