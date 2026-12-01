import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * tests/e2e/admin.spec —— Task 22 商家/运营后台端到端（ARCH_SPEC §7.4 / §7.5 / §10.6）。
 * 通过 page.route 拦截 §7.4/§7.5 接口，覆盖：登录、RBAC 菜单裁剪与越权拒绝、
 * 商家 CRUD、房态批量维护、订单强力干预、代搜派单、商品池人工归类、对话日志脱敏详情。
 */

const UUID_MERCHANT = '44444444-4444-4444-8444-444444444444';
const UUID_ROOM = '55555555-5555-4555-8555-555555555555';
const UUID_ORDER = '33333333-3333-4333-8333-333333333333';
const UUID_PRODUCT = '66666666-6666-4666-8666-666666666666';
const UUID_CONV = '22222222-2222-4222-8222-222222222222';
const UUID_TASK = '77777777-7777-4777-8777-777777777777';
const UUID_VISITOR = '11111111-1111-4111-8111-111111111111';

function envelope(data: unknown) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data, meta: { requestId: '99999999-9999-4999-8999-999999999999' } }),
  };
}

interface Captured {
  lastAuth: string | null;
  lastInventoryDates: Array<Record<string, unknown>>;
  lastAssign: Record<string, unknown> | null;
  lastOverride: Record<string, unknown> | null;
  lastProductPatch: Record<string, unknown> | null;
  merchantCreates: number;
  merchantPatches: number;
  merchantArchives: number;
}

function roleFor(username: string): { role: string; merchantId: string | null } {
  if (username === 'admin') return { role: 'super_admin', merchantId: null };
  if (username === 'operator') return { role: 'operator', merchantId: null };
  if (username === 'hotel-demo-admin') return { role: 'merchant_admin', merchantId: UUID_MERCHANT };
  return { role: 'merchant_staff', merchantId: UUID_MERCHANT };
}

async function installApiStubs(page: Page): Promise<Captured> {
  const captured: Captured = {
    lastAuth: null,
    lastInventoryDates: [],
    lastAssign: null,
    lastOverride: null,
    lastProductPatch: null,
    merchantCreates: 0,
    merchantPatches: 0,
    merchantArchives: 0,
  };

  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const auth = request.headers()['authorization'] ?? null;
    if (auth) captured.lastAuth = auth;
    const body = (() => {
      try {
        return (request.postDataJSON() ?? {}) as Record<string, unknown>;
      } catch {
        return {} as Record<string, unknown>;
      }
    })();

    if (path.endsWith('/staff/auth/login') && method === 'POST') {
      const username = String(body.username ?? '');
      const mapped = roleFor(username);
      // 会话迁移（P3-2）：access token 只驻内存；整页刷新靠 HttpOnly 刷新 Cookie 静默换取。
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'set-cookie': 'ktt_refresh=e2e-refresh; Path=/; HttpOnly; SameSite=Lax' },
        body: JSON.stringify({
          data: {
            accessToken: 'e2e-token',
            expiresIn: 3600,
            user: {
              staffUserId: UUID_VISITOR,
              username,
              displayName: username,
              role: mapped.role,
              merchantId: mapped.merchantId,
            },
          },
          meta: { requestId: '99999999-9999-4999-8999-999999999999' },
        }),
      });
      return;
    }
    if (path.endsWith('/staff/auth/refresh') && method === 'POST') {
      await route.fulfill(envelope({ accessToken: 'e2e-token', expiresIn: 3600 }));
      return;
    }

    // —— 运营后台（§7.5）——
    if (path.endsWith('/admin/merchants') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            {
              merchantId: UUID_MERCHANT,
              category: 'hotel',
              displayName: '边城宾馆',
              summary: '口岸区宾馆',
              addressText: '口岸区 1 号',
              subscriptionPlan: 'priority_199',
              version: 1,
              status: 'active',
            },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (path.endsWith('/admin/merchants') && method === 'POST') {
      captured.merchantCreates += 1;
      await route.fulfill(envelope({ merchant: { merchantId: UUID_MERCHANT, version: 1 } }));
      return;
    }
    if (path.includes('/admin/merchants/') && method === 'PATCH') {
      captured.merchantPatches += 1;
      await route.fulfill(envelope({ merchant: { merchantId: UUID_MERCHANT, version: 2 } }));
      return;
    }
    if (path.includes('/admin/merchants/') && method === 'DELETE') {
      captured.merchantArchives += 1;
      await route.fulfill(envelope({ status: 'archived' }));
      return;
    }
    if (path.endsWith('/admin/orders') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            { orderId: UUID_ORDER, orderNo: 'HT202610090001', type: 'hotel', merchantId: UUID_MERCHANT, status: 'paid', totalPayableFen: 25000, createdAt: '2026-10-09T10:00:00.000Z' },
            { orderId: '88888888-8888-4888-8888-888888888888', orderNo: 'SH202610090002', type: 'shopping', merchantId: UUID_MERCHANT, status: 'merchant_ordering', totalPayableFen: 12000, createdAt: '2026-10-09T10:05:00.000Z' },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (path.includes('/admin/hotel-orders/') && path.endsWith('/override') && method === 'POST') {
      captured.lastOverride = body;
      await route.fulfill(envelope({ order: { orderId: UUID_ORDER, status: 'merchant_confirmed' } }));
      return;
    }
    if (path.endsWith('/admin/dispatch-tasks') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [{ dispatchTaskId: UUID_TASK, shoppingOrderId: '88888888-8888-4888-8888-888888888888', status: 'pending', assignedMerchantId: null, dueAt: null, createdAt: '2026-10-09T10:06:00.000Z' }],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (path.includes('/admin/dispatch-tasks/') && path.endsWith('/assign') && method === 'POST') {
      captured.lastAssign = body;
      await route.fulfill(envelope({ task: { dispatchTaskId: UUID_TASK, status: 'assigned' } }));
      return;
    }
    if (path.endsWith('/admin/products') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            { productId: UUID_PRODUCT, sourcePlatform: '1688', sourceProductId: 'P-1', categoryId: null, titleZh: '汽车配件 A', sourceUrl: 'https://detail.1688.com/offer/1.html', minPriceFen: 1200, maxPriceFen: 1500, status: 'active', lastSyncedAt: '2026-10-09T09:00:00.000Z' },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (path.includes('/admin/products/') && method === 'PATCH') {
      captured.lastProductPatch = body;
      await route.fulfill(envelope({ product: { productId: UUID_PRODUCT, categoryId: body.categoryId ?? null } }));
      return;
    }
    if (path.endsWith('/admin/conversations') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [{ conversationId: UUID_CONV, visitorId: UUID_VISITOR, locale: 'kk-KZ', state: 'awaiting_choice', status: 'active', lastIntent: 'find_hotel', effective: true, startedAt: '2026-10-09T10:00:00.000Z' }],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (path.includes('/admin/conversations/') && method === 'GET') {
      await route.fulfill(
        envelope({
          conversation: { conversationId: UUID_CONV, visitorId: UUID_VISITOR, locale: 'kk-KZ', state: 'awaiting_choice', status: 'active', startedAt: '2026-10-09T10:00:00.000Z' },
          messages: [
            { messageId: '11111111-1111-4111-8111-111111111111', role: 'user', redactedText: '请联系 [REDACTED_PHONE]', createdAt: '2026-10-09T10:00:01.000Z' },
            { messageId: '11111111-1111-4111-8111-111111111112', role: 'assistant', redactedText: '为您找到 3 个候选', createdAt: '2026-10-09T10:00:02.000Z' },
          ],
          intentEvents: [{ intent: 'find_hotel', confidence: 0.92, outcome: 'choices', createdAt: '2026-10-09T10:00:02.000Z' }],
          linkedOrders: [],
        }),
      );
      return;
    }
    if (path.endsWith('/admin/audit-logs') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [{ auditLogId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', actorType: 'staff', actorId: UUID_VISITOR, action: 'admin.merchant.write', resourceType: 'merchant', resourceId: UUID_MERCHANT, requestId: null, createdAt: '2026-10-09T10:00:00.000Z' }],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (path.endsWith('/admin/analytics/overview') && method === 'GET') {
      await route.fulfill(
        envelope({
          traffic: { visitors: 100, sessions: 60 },
          funnels: [],
          intents: [],
          orders: { hotel: 5, shopping: 2 },
          revenue: { gmvFen: 500000, commissionFen: 50000, serviceFeeFen: 10000 },
          topMerchants: [{ merchantId: UUID_MERCHANT, displayName: '边城宾馆', leads: 12 }],
          aggregatedAt: '2026-10-09T10:00:00.000Z',
        }),
      );
      return;
    }

    // —— 商家后台（§7.4）——
    if (path.endsWith('/merchant/profile') && method === 'GET') {
      await route.fulfill(
        envelope({
          merchant: { merchantId: UUID_MERCHANT, category: 'hotel', displayName: '边城宾馆', addressText: '口岸区 1 号', contactPhoneMasked: '138****0000', status: 'active', verificationStatus: 'active', version: 1 },
          translations: [{ locale: 'zh-CN', displayName: '边城宾馆', summary: '口岸区宾馆', addressText: '口岸区 1 号', notices: null }],
          subscription: { planCode: 'priority_199', startsAt: '2026-09-01T00:00:00.000Z', endsAt: '2026-10-01T00:00:00.000Z', status: 'active' },
        }),
      );
      return;
    }
    if (path.endsWith('/merchant/hotel/orders') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [{ orderId: UUID_ORDER, orderNo: 'HT202610090001', checkIn: '2026-10-09', checkOut: '2026-10-10', roomCount: 1, totalPayableFen: 25000, status: 'paid', createdAt: '2026-10-09T10:00:00.000Z' }],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (path.includes('/merchant/hotel/orders/') && path.endsWith('/confirm') && method === 'POST') {
      await route.fulfill(envelope({ order: { orderId: UUID_ORDER, status: 'merchant_confirmed' } }));
      return;
    }
    if (path.includes('/merchant/hotel/orders/') && path.endsWith('/check-in') && method === 'POST') {
      await route.fulfill(envelope({ order: { orderId: UUID_ORDER, status: 'checked_in' } }));
      return;
    }
    if (path.endsWith('/merchant/hotel/inventory') && method === 'PUT') {
      captured.lastInventoryDates = (body.dates as Array<Record<string, unknown>>) ?? [];
      await route.fulfill(
        envelope({
          updated: captured.lastInventoryDates.map((day, index) => ({
            date: day.date,
            totalRooms: day.totalRooms,
            availableRooms: day.availableRooms,
            heldRooms: 0,
            priceFen: day.priceFen,
            version: index + 1,
          })),
        }),
      );
      return;
    }
    if (path.endsWith('/merchant/dispatch-tasks') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [{ dispatchTaskId: UUID_TASK, shoppingOrderId: '88888888-8888-4888-8888-888888888888', status: 'assigned', dueAt: '2026-10-10T12:00:00.000Z', createdAt: '2026-10-09T10:06:00.000Z' }],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (path.includes('/merchant/dispatch-tasks/') && path.endsWith('/accept') && method === 'POST') {
      await route.fulfill(envelope({ task: { dispatchTaskId: UUID_TASK, status: 'accepted' }, shoppingOrder: { orderId: UUID_ORDER } }));
      return;
    }
    if (path.endsWith('/merchant/dashboard') && method === 'GET') {
      await route.fulfill(envelope({ views: 300, leads: 20, effectiveLeads: 8, orders: 4, conversionRate: 0.4, dataDelayedMinutes: 5 }));
      return;
    }

    // —— 公共商家详情（房型 / Offering 展示）——
    if (path.startsWith('/api/v1/merchants/') && method === 'GET') {
      await route.fulfill(
        envelope({
          merchant: { merchantId: UUID_MERCHANT, category: 'hotel', displayName: '边城宾馆', legalName: '边城宾馆有限公司', addressText: '口岸区 1 号' },
          offerings: [{ offeringId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', offeringType: 'hotel_service', name: '早餐', priceFen: 2000, status: 'active' }],
          hotelRoomTypes: [{ roomTypeId: UUID_ROOM, code: 'STD', name: '标准双床房', basePriceFen: 25000 }],
        }),
      );
      return;
    }

    await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'KTT_1003', message: 'not found' } }) });
  });

  return captured;
}

async function loginAs(page: Page, username: string): Promise<void> {
  await page.goto('/login');
  await page.getByTestId('login-username').fill(username);
  await page.getByTestId('login-password').fill('DevStaff!2026');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('admin-layout')).toBeVisible();
}

test('运营登录：导航含商家库/订单/派单/商品池/对话日志，不含审计日志', async ({ page }) => {
  await installApiStubs(page);
  await loginAs(page, 'operator');
  for (const key of ['nav-merchants', 'nav-orders', 'nav-dispatch', 'nav-products', 'nav-conversations']) {
    await expect(page.getByTestId(key)).toBeVisible();
  }
  await expect(page.getByTestId('nav-audit')).toHaveCount(0);
  await expect(page.getByTestId('nav-merchant-inventory')).toHaveCount(0);
});

test('超级管理员可见审计日志入口并可查看', async ({ page }) => {
  await installApiStubs(page);
  await loginAs(page, 'admin');
  await page.getByTestId('nav-audit').click();
  await expect(page.getByTestId('audit-page')).toBeVisible();
  await expect(page.getByText('admin.merchant.write')).toBeVisible();
});

test('商家管理员仅见本商家范围：无商家库/商品池/对话日志/审计', async ({ page }) => {
  await installApiStubs(page);
  await loginAs(page, 'hotel-demo-admin');
  await expect(page.getByTestId('nav-merchant-profile')).toBeVisible();
  await expect(page.getByTestId('nav-merchant-inventory')).toBeVisible();
  for (const key of ['nav-merchants', 'nav-products', 'nav-conversations', 'nav-audit']) {
    await expect(page.getByTestId(key)).toHaveCount(0);
  }
});

test('商家员工越权直达运营路由被拒绝（RBAC 前端守卫 + 服务端边界）', async ({ page }) => {
  await installApiStubs(page);
  await loginAs(page, 'hotel-demo-staff');
  await page.goto('/merchants');
  await expect(page.getByTestId('admin-forbidden')).toBeVisible();
  await page.goto('/products');
  await expect(page.getByTestId('admin-forbidden')).toBeVisible();
  await page.goto('/merchant/inventory');
  await expect(page.getByTestId('admin-forbidden')).toBeVisible();
});

test('运营完成商家 CRUD：创建 + 编辑 + 归档', async ({ page }) => {
  const captured = await installApiStubs(page);
  await loginAs(page, 'operator');
  await page.getByTestId('nav-merchants').click();
  await expect(page.getByTestId('merchants-page')).toBeVisible();

  await page.getByTestId('merchant-create').click();
  // 精确指向创建表单的分类选择器：筛选栏 Select 自 a11y 修复起也带可访问名「分类」
  // （commit 68b840b），裸 getByLabel('分类') 会同时命中两者而触发 strict 冲突。
  await page.locator('#category').click();
  await page.getByTitle('宾馆').click();
  await page.getByLabel('法定名称').fill('边城宾馆有限公司');
  await page.getByTestId('merchant-create-name').fill('边城宾馆');
  await page.getByLabel('地址').fill('口岸区 1 号');
  await page.getByRole('button', { name: /创\s*建/ }).click();
  await expect.poll(() => captured.merchantCreates).toBe(1);

  await page.getByTestId('merchant-edit').click();
  await page.getByTestId('merchant-edit-name').fill('边城宾馆（新）');
  await page.getByRole('button', { name: /保\s*存/ }).click();
  await expect.poll(() => captured.merchantPatches).toBe(1);

  await page.getByTestId('merchant-archive').click();
  await page.getByRole('button', { name: '确 定' }).click();
  await expect.poll(() => captured.merchantArchives).toBe(1);
});

test('商家管理员批量维护房态：PUT 携带逐日 dates', async ({ page }) => {
  const captured = await installApiStubs(page);
  await loginAs(page, 'hotel-demo-admin');
  await page.getByTestId('nav-merchant-inventory').click();
  await expect(page.getByTestId('inventory-page')).toBeVisible();

  await page.getByTestId('inventory-room-type').click();
  await page.getByTitle('标准双床房（STD）').click();
  await page.getByTestId('inventory-from').fill('2026-10-09');
  await page.getByTestId('inventory-to').fill('2026-10-11');
  await page.keyboard.press('Escape');
  await page.getByTestId('inventory-total').fill('10');
  await page.getByTestId('inventory-available').fill('7');
  await page.getByTestId('inventory-price').fill('250');
  await page.getByTestId('inventory-submit').click();

  await expect.poll(() => captured.lastInventoryDates.length).toBe(3);
  expect(captured.lastInventoryDates[0]?.date).toBe('2026-10-09');
  expect(captured.lastInventoryDates[0]?.availableRooms).toBe(7);
  expect(captured.lastInventoryDates[0]?.priceFen).toBe(25000);
  await expect(page.getByTestId('inventory-result')).toBeVisible();
});

test('运营对住宿订单执行强力干预（override confirm）', async ({ page }) => {
  const captured = await installApiStubs(page);
  await loginAs(page, 'operator');
  await page.getByTestId('nav-orders').click();
  await expect(page.getByTestId('orders-page')).toBeVisible();
  await page.getByTestId('order-override-confirm').first().click();
  await page.getByTestId('override-reason').fill('运营确认：已核对房态');
  await page.getByTestId('override-confirm').click();
  await page.getByRole('button', { name: '确 定' }).click();
  await expect.poll(() => captured.lastOverride?.action).toBe('confirm');
});

test('运营派单指派给履约商家', async ({ page }) => {
  const captured = await installApiStubs(page);
  await loginAs(page, 'operator');
  await page.getByTestId('nav-dispatch').click();
  await expect(page.getByTestId('dispatch-page')).toBeVisible();
  await page.getByTestId('dispatch-assign').first().click();
  await page.getByTestId('assign-merchant-id').fill('99999999-9999-4999-8999-999999999999');
  await page.getByTestId('assign-due-at').fill('2026-10-10T12:00:00.000Z');
  await page.getByRole('button', { name: /指\s*派/ }).click();
  await expect.poll(() => captured.lastAssign?.merchantId).toBe('99999999-9999-4999-8999-999999999999');
});

test('商品池：官方兜底回填商品 category_id 为空需人工归类', async ({ page }) => {
  const captured = await installApiStubs(page);
  await loginAs(page, 'operator');
  await page.getByTestId('nav-products').click();
  await expect(page.getByTestId('products-page')).toBeVisible();
  await expect(page.getByTestId('product-uncategorized')).toBeVisible();
  await page.getByTestId('product-classify').first().click();
  await page.getByTestId('classify-category-id').fill('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
  await page.getByRole('button', { name: /保\s*存/ }).click();
  await expect.poll(() => captured.lastProductPatch?.categoryId).toBe('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
});

test('对话日志详情展示脱敏消息与意图事件', async ({ page }) => {
  await installApiStubs(page);
  await loginAs(page, 'operator');
  await page.getByTestId('nav-conversations').click();
  await expect(page.getByTestId('conversations-page')).toBeVisible();
  await page.getByText('find_hotel').first().click();
  await expect(page.getByTestId('conversation-detail')).toBeVisible();
  await expect(page.getByTestId('conversation-messages')).toContainText('[REDACTED_PHONE]');
});

test('管理端请求携带 Bearer Access Token（服务端 RBAC 边界）', async ({ page }) => {
  const captured = await installApiStubs(page);
  await loginAs(page, 'operator');
  await page.getByTestId('nav-merchants').click();
  await expect.poll(() => captured.lastAuth).toBe('Bearer e2e-token');
});

// ── 司机入口（独立主体：Bearer role='driver'，与员工 RBAC 分离）──────────────
const UUID_VEHICLE = '88888888-8888-4888-8888-888888888888';
const UUID_RIDE = '99999999-9999-4999-8999-999999999999';
const DRIVER_TOKEN = 'driver-e2e-token-0123456789';

interface DriverCaptured {
  loginBody: Record<string, unknown> | null;
  rideListAuth: string | null;
  contactCalls: number;
}

async function installDriverStubs(page: Page): Promise<DriverCaptured> {
  const captured: DriverCaptured = { loginBody: null, rideListAuth: null, contactCalls: 0 };

  await page.route('**/api/v1/driver/**', async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const auth = request.headers()['authorization'] ?? null;

    if (path.endsWith('/driver/auth/login') && method === 'POST') {
      captured.loginBody = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      await route.fulfill(
        envelope({
          vehicleId: UUID_VEHICLE,
          accessToken: DRIVER_TOKEN,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      );
      return;
    }

    if (path.endsWith('/driver/rides') && method === 'GET') {
      captured.rideListAuth = auth;
      await route.fulfill(
        envelope({
          items: [
            {
              rideRequestId: UUID_RIDE,
              originText: '霍尔果斯口岸',
              destinationText: '伊宁机场',
              passengerCount: 2,
              locale: 'zh-CN',
              createdAt: '2026-10-27T09:00:00.000Z',
              expiresAt: '2026-10-27T09:30:00.000Z',
              contactedByMe: false,
              contactedByOther: false,
              originLat: 44.2,
              originLng: 80.4,
              destinationLat: 43.9,
              destinationLng: 81.3,
            },
          ],
        }),
      );
      return;
    }

    if (path.endsWith('/contact') && method === 'POST') {
      captured.contactCalls += 1;
      await route.fulfill(envelope({ rideRequestId: UUID_RIDE, passengerPhone: '18600001234' }));
      return;
    }

    if (path.endsWith('/close') && method === 'POST') {
      await route.fulfill(envelope({ request: { rideRequestId: UUID_RIDE, status: 'closed' } }));
      return;
    }

    if (path.endsWith('/share-location') && method === 'POST') {
      await route.fulfill(envelope({ expiresAt: new Date(Date.now() + 600_000).toISOString() }));
      return;
    }

    await route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'KTT_1003', message: 'not found' } }),
    });
  });

  return captured;
}

async function loginAsDriver(page: Page, account = '新A12345', password = 'Driver!2026'): Promise<void> {
  await page.goto('/driver/login');
  await expect(page.getByTestId('driver-login-page')).toBeVisible();
  await page.getByTestId('driver-account').fill(account);
  await page.getByTestId('driver-password').fill(password);
  await page.getByTestId('driver-login-submit').click();
  await expect(page.getByTestId('driver-rides-page')).toBeVisible();
}

test('司机入口：员工登录页可进入，司机登录后看到开放叫车单（独立 Bearer）', async ({ page }) => {
  const captured = await installDriverStubs(page);

  await page.goto('/login');
  await expect(page.getByTestId('login-page')).toBeVisible();
  await page.getByTestId('driver-entry-link').click();
  await expect(page.getByTestId('driver-login-page')).toBeVisible();

  await page.getByTestId('driver-account').fill('新A12345');
  await page.getByTestId('driver-password').fill('Driver!2026');
  await page.getByTestId('driver-login-submit').click();

  await expect(page.getByTestId('driver-rides-page')).toBeVisible();
  await expect(page.getByTestId('driver-rides-table')).toContainText('霍尔果斯口岸');
  await expect(page.getByTestId('driver-rides-table')).toContainText('伊宁机场');

  expect(captured.loginBody).toEqual({ account: '新A12345', password: 'Driver!2026' });
  // 列表请求必须带司机独立令牌，而不是员工令牌。
  await expect.poll(() => captured.rideListAuth).toBe('Bearer ' + DRIVER_TOKEN);
});

test('司机联系乘客：号码仅该次响应返回一次，可复制', async ({ page }) => {
  const captured = await installDriverStubs(page);
  await loginAsDriver(page);

  await page.getByTestId('driver-contact-' + UUID_RIDE).click();
  await expect(page.getByTestId('driver-phone-' + UUID_RIDE)).toContainText('18600001234');
  expect(captured.contactCalls).toBe(1);
});

test('司机未登录直达接单台被拦回司机登录', async ({ page }) => {
  await installDriverStubs(page);
  await page.goto('/driver/rides');
  await expect(page.getByTestId('driver-login-page')).toBeVisible();
});
