import { expect, test, type Route } from '@playwright/test';

/**
 * tests/e2e/h5-detail-pages.spec —— 三类详情页端到端（ARCH_SPEC-detail-pages-v1 §3）。
 *
 * 通过 page.route 拦截接口，不依赖数据库。
 * 覆盖：商户硬条件四格与到店付披露、酒店政策与押金原路退、商品 SKU 切换后总价变化与过期禁用。
 */

const UUID_MERCHANT = '44444444-4444-4444-8444-444444444444';
const UUID_PRODUCT = '66666666-6666-4666-8666-666666666666';
const UUID_SKU_A = '77777777-7777-4777-8777-777777777777';
const UUID_SKU_B = '88888888-8888-4888-8888-888888888888';
const REQUEST_ID = '99999999-9999-4999-8999-999999999999';

function envelope(data: unknown) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data, meta: { requestId: REQUEST_ID } }),
  };
}

function merchantDetail() {
  return {
    merchant: {
      merchantId: UUID_MERCHANT,
      category: 'restaurant',
      displayName: '金桥手抓肉',
      summary: '清真手抓肉',
      addressText: '口岸路 1 号',
      longitude: 80.4,
      latitude: 44.2,
      halal: true,
      parkingTags: [],
      featureTags: [],
      supportsKazakh: false,
      supportsRussian: true,
      openNow: true,
      avgPriceFen: 4500,
      ratingAvg: 4.6,
      reviewCount: 128,
    },
    offerings: [],
    images: [],
    facilities: ['long_table'],
    detailProfile: {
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
        metricsVerifiedAt: '2026-11-19T12:00:00+08:00',
      },
      gallery: [],
      routeHint: '合作区出口右转',
      checkoutDisclosure: { driverServiceFeeFen: 0, payAtStore: true, text: '到店付给老板' },
      facilities: ['long_table'],
      reviewsSummary: { average: 4.6, sampleCount: 128, sourceLabel: 'driver_verified' },
    },
  };
}

function hotelDetail() {
  return {
    merchantId: UUID_MERCHANT,
    displayName: '金桥宾馆',
    addressText: '口岸路 2 号',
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
}

function productDetail(expiresInMinutes = 15) {
  const generatedAt = new Date();
  const expiresAt = new Date(generatedAt.getTime() + expiresInMinutes * 60_000);
  return {
    productId: UUID_PRODUCT,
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
      generatedAt: generatedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    },
    recommendation: { reasonText: '夹持宽度 7cm 以内可用', factTags: [], degraded: true },
    delivery: { daysMin: 5, daysMax: 9, pointType: 'hotel_frontdesk', note: '到前台报手机号' },
    skus: [
      { skuId: UUID_SKU_A, label: '黑色标准款', plainHint: null, priceFen: 4200, stockState: 'available' },
      { skuId: UUID_SKU_B, label: '加大款', plainHint: null, priceFen: 5000, stockState: 'available' },
    ],
    attributes: [{ code: 'width', name: '夹持宽度', value: '5–7', unit: 'cm' }],
    disclosures: [{ code: 'no_return', text: '代下单不退不换', requiredAck: true }],
    reviewsSummary: { average: null, sampleCount: 0, sourceLabel: 'driver_verified' },
    actions: ['call', 'navigate', 'submitLead'],
  };
}

async function stubApi(route: Route, overrides: { productExpiresInMinutes?: number } = {}) {
  const url = new URL(route.request().url());
  const pathname = url.pathname;

  if (pathname.endsWith('/sessions/anonymous')) {
    await route.fulfill(envelope({ visitorId: '11111111-1111-4111-8111-111111111111' }));
    return;
  }
  if (pathname.startsWith('/api/v1/merchants/')) {
    await route.fulfill(envelope(merchantDetail()));
    return;
  }
  if (pathname.startsWith('/api/v1/hotels/')) {
    await route.fulfill(envelope(hotelDetail()));
    return;
  }
  if (pathname.startsWith('/api/v1/products/')) {
    await route.fulfill(envelope(productDetail(overrides.productExpiresInMinutes ?? 15)));
    return;
  }
  await route.fulfill(envelope({ items: [], nextCursor: null }));
}

test('商户详情：硬条件四格与到店付披露首屏可见', async ({ page }) => {
  await page.route('**/api/v1/**', (route) => stubApi(route));
  await page.goto('/merchants/' + UUID_MERCHANT);

  await expect(page.getByTestId('merchant-conditions')).toBeVisible();
  await expect(page.getByTestId('merchant-conditions')).toContainText('清真');
  await expect(page.getByTestId('merchant-conditions')).toContainText('8');
  await expect(page.getByTestId('merchant-metrics')).toContainText('12');
  await expect(page.getByTestId('merchant-checkout')).toContainText('司机服务费');
  await expect(page.getByTestId('merchant-review-summary')).toContainText('128');
});

test('酒店详情：硬条件与押金原路退可见', async ({ page }) => {
  await page.route('**/api/v1/**', (route) => stubApi(route));
  await page.goto('/hotels/' + UUID_MERCHANT);

  await expect(page.getByTestId('hotel-conditions')).toBeVisible();
  await expect(page.getByTestId('hotel-conditions')).toContainText('厢式车');
  await expect(page.getByTestId('hotel-conditions')).toContainText('24 小时');
  await expect(page.getByTestId('hotel-stay-policy')).toContainText('押金');
  await expect(page.getByTestId('hotel-stay-policy')).toContainText('原路');
});

test('商品详情：切换规格后总价随之变化', async ({ page }) => {
  await page.route('**/api/v1/**', (route) => stubApi(route));
  await page.goto('/products/' + UUID_PRODUCT);

  await expect(page.getByTestId('product-quote')).toContainText('¥54.20');
  await page.getByTestId('product-sku-chip').nth(1).click();
  await expect(page.getByTestId('product-quote')).toContainText('¥62.20');
});

test('商品详情：报价过期时提交按钮禁用', async ({ page }) => {
  await page.route('**/api/v1/**', (route) => stubApi(route, { productExpiresInMinutes: -5 }));
  await page.goto('/products/' + UUID_PRODUCT);

  await expect(page.getByTestId('product-quote')).toContainText('报价已过期');
  await expect(page.getByTestId('product-submit-lead')).toBeDisabled();
});
