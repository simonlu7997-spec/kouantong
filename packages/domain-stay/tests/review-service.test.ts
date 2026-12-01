import { describe, expect, it } from 'vitest';
import { ReviewService } from '../src/application/review-service.ts';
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
    status: 'completed',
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
    version: 4,
    createdAt: new Date('2026-11-17T00:00:00Z'),
    updatedAt: new Date('2026-11-17T00:00:00Z'),
    ...overrides,
  };
}

function service(current: HotelOrderRecord, created: { input?: Record<string, unknown> } = {}) {
  let stored: Record<string, unknown> | null = null;
  return new ReviewService({
    orders: {
      create: async () => current,
      findById: async () => current,
      findByOrderNo: async () => current,
      list: async () => ({ items: [], nextCursor: null }),
      updateStatusOptimistic: async () => null,
      claimExpired: async () => [],
      listCheckedInPastCheckout: async () => [],
    },
    reviews: {
      create: async (input) => {
        created.input = input as unknown as Record<string, unknown>;
        stored = { id: 'review-1', ...input, status: 'published', createdAt: new Date(), updatedAt: new Date(), text: null };
        return stored as never;
      },
      findByOrderId: async () =>
        (stored as never) ?? null,
      findById: async () => (stored as never) ?? null,
      listByStatus: async () => [],
      moderate: async () => (stored as never) ?? null,
      listByMerchant: async () => [],
      summary: async () => ({ reviewCount: 0, ratingAvg: null }),
    },
    clock: { now: () => new Date('2026-11-17T00:00:00Z') },
  });
}

describe('ReviewService', () => {
  it('已完成订单写入标签与分项评分', async () => {
    const created: { input?: Record<string, unknown> } = {};
    const review = await service(order(), created).submit({
      visitorId: 'v-1',
      orderId: 'order-1',
      ratings: { overall: 5, cleanliness: 4 },
      tags: ['clean', 'quiet', 'clean'],
    });
    expect(review.id).toBe('review-1');
    expect(created.input?.tags).toEqual(['clean', 'quiet']);
    expect((created.input?.ratings as Record<string, number>).overall).toBe(5);
  });

  it('未完成订单拒绝评价', async () => {
    await expect(
      service(order({ status: 'checked_in' })).submit({
        visitorId: 'v-1',
        orderId: 'order-1',
        ratings: { overall: 5 },
        tags: [],
      }),
    ).rejects.toThrow(/已完成/);
  });

  it('评分越界或未知标签拒绝', async () => {
    await expect(
      service(order()).submit({ visitorId: 'v-1', orderId: 'order-1', ratings: { overall: 6 }, tags: [] }),
    ).rejects.toThrow(/1–5/);
    await expect(
      service(order()).submit({ visitorId: 'v-1', orderId: 'order-1', ratings: { overall: 5 }, tags: ['unknown_tag'] }),
    ).rejects.toThrow(/未知/);
  });

  it('非本人订单不可评价', async () => {
    await expect(
      service(order()).submit({ visitorId: 'v-2', orderId: 'order-1', ratings: { overall: 5 }, tags: [] }),
    ).rejects.toThrow(/订单不存在/);
  });
});

describe('ReviewService 审核', () => {
  function moderationService(status: 'pending' | 'published' | 'hidden', captured: { status?: string; reason?: string | null } = {}) {
    return new ReviewService({
      orders: {
        create: async () => order(),
        findById: async () => order(),
        findByOrderNo: async () => order(),
        list: async () => ({ items: [], nextCursor: null }),
        updateStatusOptimistic: async () => null,
        claimExpired: async () => [],
        listCheckedInPastCheckout: async () => [],
      },
      reviews: {
        create: async () => { throw new Error('unused'); },
        findByOrderId: async () => null,
        findById: async () => ({
          id: 'review-1',
          orderId: 'order-1',
          merchantId: 'm-1',
          visitorId: 'v-1',
          ratings: { overall: 5 },
          tags: [],
          text: '不错',
          status,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
        listByMerchant: async () => [],
        listByStatus: async () => [],
        moderate: async (input) => {
          captured.status = input.status;
          captured.reason = input.reason;
          return {
            id: input.id,
            orderId: 'order-1',
            merchantId: 'm-1',
            visitorId: 'v-1',
            ratings: { overall: 5 },
            tags: [],
            text: '不错',
            status: input.status,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
        },
        summary: async () => ({ reviewCount: 0, ratingAvg: null }),
      },
      clock: { now: () => new Date('2026-11-17T00:00:00Z') },
    });
  }

  it('通过审核置为 published', async () => {
    const captured: { status?: string } = {};
    const review = await moderationService('pending', captured).moderate({
      reviewId: 'review-1',
      action: 'publish',
      staffUserId: 'staff-1',
    });
    expect(review.status).toBe('published');
    expect(captured.status).toBe('published');
  });

  it('隐藏必须填原因', async () => {
    await expect(
      moderationService('pending').moderate({ reviewId: 'review-1', action: 'hide', staffUserId: 'staff-1' }),
    ).rejects.toThrow(/原因/);
  });

  it('隐藏写入原因', async () => {
    const captured: { reason?: string | null } = {};
    const review = await moderationService('pending', captured).moderate({
      reviewId: 'review-1',
      action: 'hide',
      reason: '含联系方式',
      staffUserId: 'staff-1',
    });
    expect(review.status).toBe('hidden');
    expect(captured.reason).toBe('含联系方式');
  });
});
