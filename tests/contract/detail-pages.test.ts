/**
 * 契约测试：三类详情页（ARCH_SPEC-detail-pages-v1 §3）。
 *
 * 只校验契约层：字段边界、枚举取值、金额分制、端点登记与幂等策略。
 * 不触数据库、不调渠道，可在 CI 独立运行。
 */
import { describe, expect, it } from 'vitest';
import { ENDPOINTS, publicApi } from '../../packages/contracts/src/index.ts';

const UUID = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const NOW = '2026-11-19T12:00:00+08:00';

function merchantProfile(overrides: Record<string, unknown> = {}) {
  return {
    originalName: '金桥手抓肉',
    translatedName: 'Цзиньцао',
    translationStatus: 'human',
    hardConditions: {
      halalLevel: 'certified',
      largeTableCapacity: 8,
      russianMenuState: 'yes',
      cardPaymentState: 'partial',
    },
    metrics: {
      pricePerPersonFen: 4500,
      driveMinutesFromOrigin: 12,
      openState: 'open',
      closesAt: '22:00',
      metricsVerifiedAt: NOW,
    },
    gallery: [],
    routeHint: '合作区出口右转第二个路口',
    checkoutDisclosure: { driverServiceFeeFen: 0, payAtStore: true, text: '到店付给老板' },
    facilities: ['long_table', 'charging'],
    reviewsSummary: { average: 4.6, sampleCount: 128, sourceLabel: 'driver_verified' },
    ...overrides,
  };
}

function productPayload(overrides: Record<string, unknown> = {}) {
  return {
    productId: UUID,
    originalTitle: '车载手机支架',
    translatedTitle: null,
    translationStatus: 'fallback_zh',
    media: [],
    quote: {
      goodsFen: 4200,
      freightFen: 800,
      serviceFeeFen: 420,
      totalFen: 5420,
      currency: 'CNY',
      generatedAt: NOW,
      expiresAt: NOW,
    },
    recommendation: { reasonText: '夹持宽度 7cm 以内可用', factTags: ['seller_a'], degraded: true },
    delivery: { daysMin: 5, daysMax: 9, pointType: 'hotel_frontdesk', note: '到前台报手机号' },
    skus: [
      { skuId: UUID2, label: '黑色标准款', plainHint: '适配 4.7–6.8 英寸', priceFen: 4200, stockState: 'available' },
    ],
    attributes: [{ code: 'width', name: '夹持宽度', value: '5–7', unit: 'cm' }],
    disclosures: [{ code: 'no_return', text: '代下单不退不换', requiredAck: true }],
    reviewsSummary: { average: null, sampleCount: 0, sourceLabel: 'driver_verified' },
    actions: ['call', 'navigate', 'submitLead'],
    ...overrides,
  };
}

describe('商户详情契约', () => {
  it('接受合法硬条件与三语状态', () => {
    const parsed = publicApi.merchantDetailProfileSchema.parse(merchantProfile());
    expect(parsed.hardConditions.halalLevel).toBe('certified');
    expect(parsed.checkoutDisclosure.driverServiceFeeFen).toBe(0);
  });

  it('拒绝非法清真等级', () => {
    expect(() =>
      publicApi.merchantDetailProfileSchema.parse(
        merchantProfile({ hardConditions: { ...merchantProfile().hardConditions, halalLevel: 'unknown' } }),
      ),
    ).toThrow();
  });

  it('司机服务费必须为 0，不得出现平台抽佣', () => {
    expect(() =>
      publicApi.merchantDetailProfileSchema.parse(
        merchantProfile({ checkoutDisclosure: { driverServiceFeeFen: 500, payAtStore: true, text: 'x' } }),
      ),
    ).toThrow();
  });
});

describe('酒店详情契约', () => {
  it('住宿政策只允许原路退', () => {
    const payload = {
      merchantId: UUID,
      displayName: '金桥宾馆',
      addressText: '口岸路 1 号',
      latitude: 44.2,
      longitude: 80.4,
      profile: {
        originalName: '金桥宾馆',
        translatedName: null,
        translationStatus: 'fallback_zh',
        hardConditions: {
          parkingVehicleClass: 'van',
          russianFrontdeskState: 'yes',
          hotWaterState: 'all_day',
          registrationMaterialState: 'passport_only',
        },
        metrics: { bedPriceFen: 5800, driveMinutesFromOrigin: 8, frontdeskLive: true, availableTonight: true },
        stayPolicy: {
          checkInTime: '14:00',
          checkOutTime: '12:00',
          depositFen: 10000,
          depositRefundMode: 'original_route',
          paymentMode: 'online_alipay',
          depositNote: '退房原路退回',
        },
        roomTypes: [],
        gallery: [],
        parkingNote: '院内有停车位',
        facilities: ['hot_water'],
        reviewsSummary: { average: null, sampleCount: 0, sourceLabel: 'driver_verified' },
      },
    };
    expect(publicApi.hotelDetailSchema.parse(payload).profile.stayPolicy.depositRefundMode).toBe(
      'original_route',
    );

    expect(() =>
      publicApi.hotelDetailSchema.parse({
        ...payload,
        profile: { ...payload.profile, stayPolicy: { ...payload.profile.stayPolicy, depositRefundMode: 'cash' } },
      }),
    ).toThrow();
  });
});

describe('商品详情契约', () => {
  it('接受分制报价与 SKU', () => {
    const parsed = publicApi.productDetailSchema.parse(productPayload());
    expect(parsed.quote.currency).toBe('CNY');
    expect(parsed.quote.totalFen).toBe(5420);
  });

  it('拒绝非人民币报价', () => {
    expect(() =>
      publicApi.productDetailSchema.parse(
        productPayload({ quote: { ...productPayload().quote, currency: 'KZT' } }),
      ),
    ).toThrow();
  });

  it('拒绝负数金额', () => {
    expect(() =>
      publicApi.productDetailSchema.parse(productPayload({ quote: { ...productPayload().quote, totalFen: -1 } })),
    ).toThrow();
  });

  it('商品页动作不含支付或购物车', () => {
    // book 属于酒店合法动作；商品页必须拒绝的是 pay / cart 这类交易动作。
    expect(() =>
      publicApi.productDetailSchema.parse(productPayload({ actions: ['call', 'pay'] })),
    ).toThrow();
    expect(() =>
      publicApi.productDetailSchema.parse(productPayload({ actions: ['cart'] })),
    ).toThrow();
  });
});

describe('详情页留资契约', () => {
  it('商户留资默认偏好为空数组、电话可空', () => {
    const parsed = publicApi.merchantLeadInputSchema.parse({ headcount: 3, budgetFen: 5000 });
    expect(parsed.preferenceTags).toEqual([]);
    expect(parsed.contactPhone).toBeNull();
  });

  it('联系电话过短被拒绝', () => {
    expect(() =>
      publicApi.merchantLeadInputSchema.parse({ headcount: 3, budgetFen: null, contactPhone: '123' }),
    ).toThrow();
  });

  it('商品留资 skuUncertain 默认 false', () => {
    const parsed = publicApi.productLeadInputSchema.parse({ budgetFen: null });
    expect(parsed.skuUncertain).toBe(false);
    expect(parsed.skuId).toBeNull();
  });
});

describe('详情页端点登记', () => {
  const required = [
    ['getMerchant', 'GET', '/merchants/{id}', 'public'],
    ['merchantDetailReviews', 'GET', '/merchants/{id}/reviews', 'public'],
    ['createMerchantLead', 'POST', '/merchants/{id}/leads', 'visitor'],
    ['getHotelDetail', 'GET', '/hotels/{id}', 'public'],
    ['hotelDetailReviews', 'GET', '/hotels/{id}/reviews', 'public'],
    ['getProduct', 'GET', '/products/{id}', 'public'],
    ['productReviews', 'GET', '/products/{id}/reviews', 'public'],
    ['createProductLead', 'POST', '/products/{id}/leads', 'visitor'],
    ['productAlternatives', 'GET', '/products/{id}/alternatives', 'public'],
  ] as const;

  it.each(required)('%s 已登记且鉴权正确', (operationId, method, path, auth) => {
    const endpoint = ENDPOINTS.find((entry) => entry.operationId === operationId);
    expect(endpoint, operationId + ' 未登记').toBeTruthy();
    expect(endpoint?.method).toBe(method);
    expect(endpoint?.path).toBe(path);
    expect(endpoint?.auth).toBe(auth);
  });

  it('两个留资端点必须要求幂等键', () => {
    for (const operationId of ['createMerchantLead', 'createProductLead']) {
      const endpoint = ENDPOINTS.find((entry) => entry.operationId === operationId);
      expect(endpoint?.idempotency, operationId).toBe('idempotency-key-required');
    }
  });

  it('详情页端点不新增错误码', () => {
    const allowed = new Set([
      'KTT_1000', 'KTT_1001', 'KTT_1002', 'KTT_1003', 'KTT_1004',
      'KTT_1100', 'KTT_2101', 'KTT_2102', 'KTT_2301', 'KTT_2401', 'KTT_9000',
    ]);
    const detailIds = [
      'getMerchant', 'merchantDetailReviews', 'createMerchantLead',
      'previewMerchantRecommendation', 'getHotelDetail', 'hotelDetailReviews',
      'getProduct', 'productReviews', 'createProductLead', 'productAlternatives',
    ];
    for (const operationId of detailIds) {
      const endpoint = ENDPOINTS.find((entry) => entry.operationId === operationId);
      for (const code of endpoint?.errorCodes ?? []) {
        expect(allowed.has(code), operationId + ' 使用了未登记错误码 ' + code).toBe(true);
      }
    }
  });
});
