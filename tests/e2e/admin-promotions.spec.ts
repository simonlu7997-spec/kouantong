import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * tests/e2e/admin-promotions.spec —— 推广投放后台端到端（ARCH_SPEC_redesign_v2 §5.1.3）
 *
 * 覆盖：列表渲染（三语状态/投放位文案）、编辑提交（PATCH + version 乐观锁 + Idempotency-Key）、
 * 归档提交（DELETE + reason）与列表刷新。接口用 page.route 拦截，不依赖真实数据库。
 */

const UUID_PROMO = '88888888-8888-4888-8888-888888888888';
const UUID_STAFF = '11111111-1111-4111-8111-111111111111';

function envelope(data: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify({ data, meta: { requestId: '99999999-9999-4999-8999-999999999999' } }),
  };
}

interface Captured {
  patchBody: Record<string, unknown> | null;
  patchPath: string | null;
  idempotencyKey: string | null;
  deleteBody: Record<string, unknown> | null;
  deletePath: string | null;
  listCalls: number;
}

async function installStubs(page: Page): Promise<Captured> {
  const captured: Captured = {
    patchBody: null,
    patchPath: null,
    idempotencyKey: null,
    deleteBody: null,
    deletePath: null,
    listCalls: 0,
  };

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

    if (path.endsWith('/staff/auth/login') && method === 'POST') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'set-cookie': 'ktt_refresh=e2e-refresh; Path=/; HttpOnly; SameSite=Lax' },
        body: JSON.stringify({
          data: {
            accessToken: 'e2e-token',
            expiresIn: 3600,
            user: {
              staffUserId: UUID_STAFF,
              username: 'admin',
              displayName: '超级管理员',
              role: 'super_admin',
              merchantId: null,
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
    if (path.endsWith('/admin/promotions') && method === 'GET') {
      captured.listCalls += 1;
      await route.fulfill(
        envelope({
          items: [
            {
              id: UUID_PROMO,
              campaignCode: 'E2E_BANNER',
              advertiserName: '测试广告主',
              placement: 'HOME_BANNER',
              status: 'active',
              targetType: 'app_target',
              targetValue: '/stay',
              imageUrl: null,
              priority: 100,
              startsAt: '2026-11-01T00:00:00.000Z',
              endsAt: '2026-11-30T00:00:00.000Z',
              version: 1,
            },
          ],
          nextCursor: null,
        }),
      );
      return;
    }
    if (path.includes('/admin/promotions/') && method === 'PATCH') {
      captured.patchPath = path;
      captured.patchBody = body;
      captured.idempotencyKey = request.headers()['idempotency-key'] ?? null;
      await route.fulfill(envelope({ promotion: { id: UUID_PROMO, version: 2 } }));
      return;
    }
    if (path.includes('/admin/promotions/') && method === 'DELETE') {
      captured.deletePath = path;
      captured.deleteBody = body;
      await route.fulfill(envelope({ status: 'archived' }));
      return;
    }

    // 其它后台请求（菜单/会话等）一律给空成功响应，避免 404 噪音影响断言。
    await route.fulfill(envelope({ items: [], nextCursor: null }));
  });

  return captured;
}

async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByTestId('login-username').fill('admin');
  await page.getByTestId('login-password').fill('DevStaff!2026');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('admin-layout')).toBeVisible();
}

test.describe('推广投放后台', () => {
  test('列表渲染三语文案并可编辑、归档', async ({ page }) => {
    const captured = await installStubs(page);
    await loginAsAdmin(page);
    await page.goto('/promotions');

    await expect(page.getByTestId('promotions-page')).toBeVisible();
    await expect(page.getByText('E2E_BANNER')).toBeVisible();
    await expect(page.getByText('首页通栏 AD-01')).toBeVisible();
    await expect(page.getByText('投放中')).toBeVisible();

    // —— 编辑：PATCH + version + Idempotency-Key ——
    await page.getByTestId('promo-edit-E2E_BANNER').click();
    const advertiser = page.getByLabel('广告主');
    await expect(advertiser).toHaveValue('测试广告主');
    await advertiser.fill('改后广告主');
    // antd 会在两个汉字的按钮文案中插入空格（"保 存"），用正则匹配避免脆断言。
    await page.getByRole('button', { name: /^保\s*存$/ }).click();

    await expect.poll(() => captured.patchBody).not.toBeNull();
    expect(captured.patchPath).toContain('/admin/promotions/' + UUID_PROMO);
    expect(captured.patchBody?.advertiserName).toBe('改后广告主');
    expect(captured.patchBody?.version).toBe(1);
    expect(captured.idempotencyKey).toBeTruthy();
    await expect(page.getByText('已保存推广')).toBeVisible();

    // —— 归档：DELETE + reason，并刷新列表 ——
    const listCallsBefore = captured.listCalls;
    await page.getByRole('button', { name: /^归\s*档$/ }).first().click();
    await page.getByRole('button', { name: /^确\s*定$/ }).click();

    await expect.poll(() => captured.deleteBody).not.toBeNull();
    expect(captured.deletePath).toContain('/admin/promotions/' + UUID_PROMO);
    expect(typeof captured.deleteBody?.reason).toBe('string');
    await expect.poll(() => captured.listCalls).toBeGreaterThan(listCallsBefore);
  });
});
