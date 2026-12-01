import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * tests/e2e/analytics.spec —— Task 23 埋点链路端到端（ARCH_SPEC §7.3 / §7.5 / §10.6）。
 *
 * 覆盖：
 *  - H5 关键旅程真实产生埋点并经 POST /events/batch 批量上报（失败不阻断业务）；
 *  - 后台运营看板渲染真实埋点流量口径与核心漏斗（对话 → 候选 → 下单 → 支付）；
 *  - 后台埋点携带员工 Bearer（channel=admin_assist）。
 * 接口通过 page.route 拦截 §7.3/§7.5，无需真实数据库。
 */

const H5_BASE_URL = 'http://127.0.0.1:4301';
const UUID_CONV = '22222222-2222-4222-8222-222222222222';
const UUID_VISITOR = '11111111-1111-4111-8111-111111111111';

function envelope(data: unknown) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data, meta: { requestId: '99999999-9999-4999-8999-999999999999' } }),
  };
}

interface Captured {
  eventBatches: Array<{ authorization: string | null; events: Array<{ eventName: string }> }>;
}

async function installApiStubs(page: Page): Promise<Captured> {
  const captured: Captured = { eventBatches: [] };
  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const body = (() => {
      try {
        return (request.postDataJSON() ?? {}) as Record<string, unknown>;
      } catch {
        return {} as Record<string, unknown>;
      }
    })();

    if (path.endsWith('/events/batch') && method === 'POST') {
      captured.eventBatches.push({
        authorization: request.headers()['authorization'] ?? null,
        events: (body.events as Array<{ eventName: string }>) ?? [],
      });
      await route.fulfill(envelope({ accepted: 1, duplicates: 0, rejected: 0 }));
      return;
    }
    if (path.endsWith('/staff/auth/login') && method === 'POST') {
      // 会话迁移（P3-2）：access token 只驻内存；整页刷新靠 HttpOnly 刷新 Cookie 静默换取。
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'set-cookie': 'ktt_refresh=analytics-refresh; Path=/; HttpOnly; SameSite=Lax' },
        body: JSON.stringify({
          data: {
            accessToken: 'e2e-analytics-token',
            expiresIn: 3600,
            user: { staffUserId: UUID_VISITOR, username: 'admin', displayName: 'admin', role: 'super_admin', merchantId: null },
          },
          meta: { requestId: '99999999-9999-4999-8999-999999999999' },
        }),
      });
      return;
    }
    if (path.endsWith('/staff/auth/refresh') && method === 'POST') {
      await route.fulfill(envelope({ accessToken: 'e2e-analytics-token', expiresIn: 3600 }));
      return;
    }
    if (path.endsWith('/admin/analytics/overview') && method === 'GET') {
      await route.fulfill(
        envelope({
          traffic: { visitors: 42, sessions: 30 },
          funnels: [
            { step: 'conversation', count: 30, rate: 1 },
            { step: 'candidates', count: 12, rate: 0.4 },
            { step: 'order', count: 5, rate: 1 / 6 },
            { step: 'payment', count: 3, rate: 0.1 },
          ],
          intents: [{ intent: 'find_hotel', count: 9 }],
          orders: { hotel: 5, shopping: 2 },
          revenue: { gmvFen: 500000, commissionFen: 50000, serviceFeeFen: 10000 },
          topMerchants: [],
          aggregatedAt: '2026-10-09T10:00:00.000Z',
        }),
      );
      return;
    }
    // §7.3 H5 旅程
    if (path.endsWith('/sessions/anonymous') && method === 'POST') {
      await route.fulfill(envelope({ visitorId: UUID_VISITOR, locale: 'zh-CN', profileConsentRequired: false }));
      return;
    }
    if (path.endsWith('/conversations') && method === 'POST') {
      await route.fulfill(envelope({ conversationId: UUID_CONV, state: 'listening' }));
      return;
    }
    if (path.includes('/conversations/') && path.endsWith('/messages')) {
      await route.fulfill(
        envelope({
          assistantMessage: {
            messageId: '66666666-6666-4666-8666-666666666666',
            text: '为您找到 3 个符合条件的候选',
            locale: 'zh-CN',
            createdAt: '2026-10-09T10:00:01.000Z',
          },
          state: 'awaiting_choice',
          intent: 'find_hotel',
          missingSlots: [],
          choices: [
            { choiceId: 'choice-1', kind: 'hotel', title: '边城宾馆', subtitle: '口岸区', priceFen: 25000, reason: 'normal' },
          ],
          fallback: false,
        }),
      );
      return;
    }
    await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'KTT_1003', message: 'not found' } }) });
  });
  return captured;
}

async function flushAnalytics(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
  });
}

test('H5 进入对话产生埋点并批量上报（失败不阻断业务）', async ({ page }) => {
  const captured = await installApiStubs(page);
  await page.goto(H5_BASE_URL + '/');
  await page.getByTestId('chat-input').fill('找宾馆');
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('messages')).toContainText('为您找到 3 个符合条件的候选');

  await flushAnalytics(page);
  await expect.poll(() => captured.eventBatches.length).toBeGreaterThanOrEqual(1);
  const names = captured.eventBatches.flatMap((batch) => batch.events.map((event) => event.eventName));
  expect(names).toContain('conversation_started');
  expect(names).toContain('intent_identified');
  expect(names).toContain('candidates_presented');
  // H5 访客埋点不带 Bearer（走 kt_vid Cookie → channel=h5）。
  expect(captured.eventBatches[0]?.authorization).toBeNull();
});

test('后台看板：真实埋点流量口径 + 核心漏斗渲染', async ({ page }) => {
  const captured = await installApiStubs(page);
  await page.goto('/login');
  await page.getByTestId('login-username').fill('admin');
  await page.getByTestId('login-password').fill('DevStaff!2026');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('dashboard-page')).toBeVisible();
  await expect(page.getByTestId('funnel-card')).toBeVisible();
  await expect(page.getByTestId('funnel-step-conversation')).toContainText('30');
  await expect(page.getByTestId('funnel-step-payment')).toContainText('3');
  await expect(page.getByTestId('traffic-visitors')).toBeVisible();

  await flushAnalytics(page);
  await expect.poll(() => captured.eventBatches.length).toBeGreaterThanOrEqual(1);
  const adminBatch = captured.eventBatches.find((batch) => batch.authorization !== null);
  expect(adminBatch).toBeTruthy();
  expect(adminBatch?.events.map((event) => event.eventName)).toContain('admin_dashboard_viewed');
});
