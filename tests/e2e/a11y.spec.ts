/**
 * tests/e2e/a11y.spec.ts —— 无障碍 gate 第二层：真实浏览器 + axe-core 全量规则（P2-5 升级）。
 *
 * 分层（见 logs/task-*.log 的分层取舍说明）：
 *   第一层：tests/a11y/h5-a11y.test.ts —— 零依赖静态规则（快、无浏览器），落在 PR gate；
 *   第二层：本文件 —— 真实浏览器 + axe-core，扫描本地构建产物，落在受控集成 gate。
 *
 * 关键性质：
 *  - 不依赖公网隧道：页面来自本地构建产物（dist）+ 仓库自带 apps/<app>/scripts/serve.mjs，
 *    由 playwright.config.ts 的 webServer 在 127.0.0.1:4301（H5）/ 127.0.0.1:4402（admin）提供；
 *  - 唯一新增依赖 axe-core（版本锁定在根 package.json），源码直接注入页面，
 *    不再引入 @axe-core/playwright 等额外工具链；
 *  - 规则集：WCAG 2.1 A + AA + WCAG 2.2 AA（runOnly tags = wcag2a, wcag2aa, wcag22aa）。
 *    WCAG 2.2 没有独立的 A 级 axe tag（axe 4.14.0 无 wcag22a）：2.2.x 的 A 级条目复用既有
 *    wcag2a / wcag221 / wcag222，AA 级由 wcag22aa 覆盖（该 tag 只有 target-size 一条规则，
 *    且 axe 默认 disabled → 本 gate 用 rules 覆盖显式启用，否则 2.2 覆盖会落空）。
 *    best-practice 未开启（取舍见日志）；
 *  - 覆盖：H5 4 页 + admin 登录页 + admin 登录后 5 个表格密集页（真实 UI 登录 + 只读 API 桩）；
 *  - 自证非空跑：每次扫描打印「页面 + axe 版本 + 执行规则数 + violations 数」，
 *    并有一条「注入已知缺陷 → axe 必须报红」的自检测试。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { AXE_ALLOWLIST } from '../a11y/axe-allowlist.ts';

const H5_BASE_URL = 'http://127.0.0.1:4301';
// 注意：4402 是测试专用端口，**不是**生产后台端口（生产后台 :3402 由 com.kouantong.admin 常驻）。
const ADMIN_BASE_URL = 'http://127.0.0.1:4402';

const UUID_ORDER = '33333333-3333-4333-8333-333333333333';
const UUID_ROOM = '55555555-5555-4555-8555-555555555555';
const UUID_MERCHANT = '44444444-4444-4444-8444-444444444444';
const UUID_VISITOR = '11111111-1111-4111-8111-111111111111';
const UUID_REQUEST = '99999999-9999-4999-8999-999999999999';
const UUID_PRODUCT = '66666666-6666-4666-8666-666666666666';
const UUID_CONV = '22222222-2222-4222-8222-222222222222';
const UUID_DISPATCH = '77777777-7777-4777-8777-777777777777';

/**
 * axe-core 规则集：WCAG 2.1 A + AA + WCAG 2.2 AA（不含 best-practice，取舍见 log）。
 * wcag22aa 在 axe 4.14.0 只对应 target-size 一条规则，且默认 disabled；
 * 通过下面的 AXE_RULE_OVERRIDES 显式启用，确保 WCAG 2.2 覆盖真实生效。
 */
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag22aa'] as const;

/** 显式启用 WCAG 2.2 的 target-size（axe 默认关闭，不启用等于 WCAG 2.2 覆盖落空）。 */
const AXE_RULE_OVERRIDES: Record<string, { enabled: boolean }> = { 'target-size': { enabled: true } };

/** 阻断性影响级别：critical / serious / moderate 必须为 0（minor 单独记录为已知项，不静默）。 */
const BLOCKING_IMPACTS = new Set(['critical', 'serious', 'moderate']);

/** 从任意工作目录向上查找已安装的 axe-core，避免依赖 cwd/__dirname 语义。 */
function findAxeSource(): string {
  let dir = process.cwd();
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.join(dir, 'node_modules', 'axe-core', 'axe.min.js');
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8');
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('axe-core 未安装：找不到 node_modules/axe-core/axe.min.js');
}

const AXE_SOURCE = findAxeSource();

interface AxeNode {
  target: string[];
  html: string;
  failureSummary?: string;
}
interface AxeViolation {
  id: string;
  impact: string | null;
  help: string;
  helpUrl: string;
  nodes: AxeNode[];
}
interface AxeResults {
  violations: AxeViolation[];
  passes: unknown[];
  incomplete: unknown[];
  inapplicable: unknown[];
  testEngine?: { version?: string };
}

/**
 * 等待指定容器内的 CSS 动画/过渡结束（不含页面其它部分）。
 *
 * 原因（第五批实测）：antd Modal 淡入期间整层半透明，axe 若此时取样会把「混合色」当最终配色 ——
 * 实心按钮被读成 #1e6ded / 文字 #e8f0fd、对比度 4.1:1，而稳定态是 #0f6bff / #fff = 4.60:1，属假违规。
 * 只等目标容器（不全局等待），避免影响 loading 等本就要看「运行中」状态的用例。
 */
async function settleWithin(locator: Locator): Promise<void> {
  await locator
    .evaluate(async (element) => {
      await Promise.all(
        element
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished.catch(() => undefined)),
      );
    })
    .catch(() => undefined);
}

/**
 * 注入 axe 源码并在当前页面执行 WCAG 2.1 A/AA + WCAG 2.2 AA 扫描；返回原始结果并打印自证信息。
 *
 * `rootSelector` 存在时只扫描该子树：模态打开时背后内容既 inert、又被半透明遮罩压暗，
 * 整体扫描会把「压暗后的底色」当成对比度基准，产生 4.1:1 这类**假违规**（稳定态 4.60:1）。
 */
async function scan(page: Page, pageLabel: string, rootSelector?: string): Promise<AxeResults> {
  // serve.mjs 下发 script-src 'self'，addScriptTag 的内联脚本会被 CSP 拦截；
  // 改用 CDP Runtime.evaluate（不受页面 CSP 限制）注入 axe 源码。
  await page.evaluate(AXE_SOURCE);
  const results = (await page.evaluate(
    async (options: { tags: readonly string[]; rules: Record<string, { enabled: boolean }>; rootSelector?: string }) => {
      const axe = (window as unknown as {
        axe?: { run: (context: unknown, options: unknown) => Promise<unknown> };
      }).axe;
      if (!axe) throw new Error('axe-core 未注入到页面');
      const root = options.rootSelector ? document.querySelector(options.rootSelector) : document;
      if (!root) throw new Error('扫描根节点不存在：' + String(options.rootSelector));
      return await axe.run(root, {
        runOnly: { type: 'tag', values: [...options.tags] },
        rules: options.rules,
      });
    },
    { tags: AXE_TAGS, rules: AXE_RULE_OVERRIDES, rootSelector },
  )) as AxeResults;

  const rulesRun =
    results.passes.length + results.violations.length + results.incomplete.length + results.inapplicable.length;
  const axeVersion = results.testEngine?.version ?? 'unknown';
  // 自证非空跑：至少执行到规则，否则扫描器失效（注入/规则集有问题）。
  expect(rulesRun, 'axe 执行规则数应 > 0（扫描器自证）').toBeGreaterThan(0);
  console.log(
    '[a11y] ' +
      pageLabel +
      ' → axe-core ' +
      axeVersion +
      ' 执行规则 ' +
      String(rulesRun) +
      ' 条，violations=' +
      String(results.violations.length) +
      '（passes=' +
      String(results.passes.length) +
      '/incomplete=' +
      String(results.incomplete.length) +
      '）',
  );
  test.info().annotations.push({
    type: 'a11y-scan',
    description:
      pageLabel + ' axe=' + axeVersion + ' rules=' + String(rulesRun) + ' violations=' + String(results.violations.length),
  });
  expect(axeVersion, 'axe-core 版本应为锁定的 4.14.0').toBe('4.14.0');
  return results;
}

function formatViolations(violations: AxeViolation[]): string {
  return violations
    .map(
      (v) =>
        '  - [' +
        (v.impact ?? 'unknown') +
        '] ' +
        v.id +
        ': ' +
        v.help +
        '\n' +
        v.nodes
          .map((n) => '      ' + n.target.join(' ') + ' :: ' + n.html.replace(/\s+/g, ' ').slice(0, 120))
          .join('\n'),
    )
    .join('\n');
}

/**
 * 断言：阻断性违规（critical/serious/moderate）为 0；仅白名单内条目可豁免，
 * 其余一律失败。minor 级别作为「已知历史项」显式打印/注解，绝不静默。
 */
function assertA11yClean(results: AxeResults, pageLabel: string): void {
  const allowed = AXE_ALLOWLIST.filter((entry) => entry.page === pageLabel);
  const exempted: AxeViolation[] = [];
  const knownMinor: AxeViolation[] = [];
  const blocking: AxeViolation[] = [];
  for (const violation of results.violations) {
    if (allowed.some((entry) => entry.rule === violation.id)) exempted.push(violation);
    else if (violation.impact === 'minor') knownMinor.push(violation);
    else if (violation.impact === null || BLOCKING_IMPACTS.has(violation.impact)) blocking.push(violation);
    else knownMinor.push(violation);
  }
  if (exempted.length > 0) {
    console.log('[a11y] ' + pageLabel + ' 命中可审计白名单：' + exempted.map((v) => v.id).join(', '));
  }
  if (knownMinor.length > 0) {
    const summary = knownMinor.map((v) => v.id + '(' + (v.impact ?? 'unknown') + ')').join(', ');
    console.log('[a11y] ' + pageLabel + ' 已知 minor 项（记录，不静默）：' + summary);
    test.info().annotations.push({ type: 'a11y-known-minor', description: pageLabel + ' ' + summary });
  }
  expect(blocking, '[a11y] ' + pageLabel + ' 存在未豁免的可及性违规：\n' + formatViolations(blocking)).toEqual([]);
}

function envelope(data: unknown) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data, meta: { requestId: '99999999-9999-4999-8999-999999999999' } }),
  };
}

/** H5 桩的可注入行为（第五批：深链的 loading 态与不存在态）。 */
interface H5StubOptions {
  /** pathname 含该子串的请求返回 KTT_1003 未找到（扫「订单不存在」态）。 */
  failIncludes?: string;
  /** pathname 含该子串的请求延迟指定毫秒（扫深链 loading 态）。 */
  delayIncludes?: string;
  delayMs?: number;
}

/** H5 只读页面渲染所需的最小接口桩（不触发下单等写操作）。 */
async function installH5Stubs(page: Page, options: H5StubOptions = {}): Promise<void> {
  await page.route('**/api/v1/**', async (route: Route) => {
    const pathname = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (options.failIncludes && pathname.includes(options.failIncludes)) {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'KTT_1003' } }),
      });
      return;
    }
    if (options.delayIncludes && pathname.includes(options.delayIncludes)) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs ?? 2000));
    }
    if (pathname.endsWith('/sessions/anonymous')) {
      await route.fulfill(envelope({ visitorId: UUID_VISITOR, locale: 'zh-CN', profileConsentRequired: false }));
      return;
    }
    if (pathname.endsWith('/events/batch')) {
      await route.fulfill({ status: 202, contentType: 'application/json', body: '{}' });
      return;
    }
    if (pathname.endsWith('/hotels/availability')) {
      await route.fulfill(
        envelope({
          items: [
            {
              merchantId: UUID_MERCHANT,
              merchantName: '边城宾馆',
              roomTypeId: UUID_ROOM,
              roomTypeName: '标准双床房',
              nightlyPriceFen: 25000,
              roomAmountFen: 25000,
              depositFen: 0,
              availableRooms: 5,
              capacity: 2,
              bedType: 'double',
              distanceMeters: 800,
              supportsKazakh: true,
              supportsRussian: true,
              parkingTags: ['truck'],
            },
          ],
          inventoryAsOf: '2026-10-09T10:00:00.000Z',
        }),
      );
      return;
    }
    if (pathname.includes('/hotel-orders/') && method === 'GET') {
      await route.fulfill(
        envelope({
          order: {
            orderId: UUID_ORDER,
            orderNo: 'HT202610090001',
            merchantId: UUID_MERCHANT,
            roomTypeId: UUID_ROOM,
            checkIn: '2026-10-09',
            checkOut: '2026-10-10',
            guestCount: 1,
            roomCount: 1,
            nightlyPriceFen: 25000,
            roomAmountFen: 25000,
            depositFen: 0,
            commissionFen: 2500,
            totalPayableFen: 25000,
            status: 'pending_payment',
            holdExpiresAt: '2026-10-09T10:15:00.000Z',
            version: 1,
            createdAt: '2026-10-09T10:00:00.000Z',
          },
          payment: null,
          splits: [],
        }),
      );
      return;
    }
    if (pathname.endsWith('/shopping/requests') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            {
              requestId: UUID_REQUEST,
              requestNo: 'SR20261008ABCD1234',
              status: 'searching',
              summary: 'iPhone 15 手机壳',
              budgetMaxFen: 10000,
              conversationId: UUID_VISITOR,
              createdAt: '2026-10-09T10:00:03.000Z',
            },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    await route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'KTT_1003' } }),
    });
  });
}

test.describe('H5 主要页面（真实构建产物 + 本地服务）', () => {
  // ARCH_SPEC §10.6：H5 以 360×800 移动视口扫描（channel 由 a11y project 统一配置）。
  test.use({ viewport: { width: 360, height: 800 } });

  test('首页 /（四宫格 + 语言胶囊 + 进行中事项）', async ({ page }) => {
    await installH5Stubs(page);
    await page.goto(H5_BASE_URL + '/');
    await expect(page.getByTestId('home-page')).toBeVisible();
    await expect(page.getByTestId('business-cards')).toBeVisible();
    await expect(page.getByTestId('home-ask')).toBeVisible();
    assertA11yClean(await scan(page, 'h5:/'), 'h5:/');
  });

  test('对话页 /chat（语音按钮 + 输入框）', async ({ page }) => {
    await installH5Stubs(page);
    await page.goto(H5_BASE_URL + '/chat');
    await expect(page.getByTestId('chat-page')).toBeVisible();
    await expect(page.getByTestId('voice-button')).toBeVisible();
    assertA11yClean(await scan(page, 'h5:/chat'), 'h5:/chat');
  });

  test('住宿页 /stay（查询结果卡片渲染后）', async ({ page }) => {
    await installH5Stubs(page);
    await page.goto(H5_BASE_URL + '/stay');
    await expect(page.getByTestId('stay-page')).toBeVisible();
    await page.getByTestId('hotel-search').click();
    await expect(page.getByTestId('hotel-results')).toContainText('边城宾馆');
    assertA11yClean(await scan(page, 'h5:/stay'), 'h5:/stay');
  });

  test('代搜页 /shop（需求列表渲染后）', async ({ page }) => {
    await installH5Stubs(page);
    await page.goto(H5_BASE_URL + '/shop');
    await expect(page.getByTestId('shop-page')).toBeVisible();
    await expect(page.getByTestId('shopping-requests')).toContainText('SR20261008ABCD1234');
    assertA11yClean(await scan(page, 'h5:/shop'), 'h5:/shop');
  });

  test('出行页 /ride（表单渲染后）', async ({ page }) => {
    await installH5Stubs(page);
    await page.goto(H5_BASE_URL + '/ride');
    await expect(page.getByTestId('ride-page')).toBeVisible();
    assertA11yClean(await scan(page, 'h5:/ride'), 'h5:/ride');
  });

  test('订单状态卡 /stay?orderId（订单详情渲染后）', async ({ page }) => {
    await installH5Stubs(page);
    await page.goto(H5_BASE_URL + '/stay?orderId=' + UUID_ORDER);
    await expect(page.getByTestId('order-status-card')).toBeVisible();
    await expect(page.getByTestId('order-no')).toContainText('HT202610090001');
    assertA11yClean(await scan(page, 'h5:/stay#order'), 'h5:/stay#order');
  });

  test('深链 loading 态 /stay?orderId（响应延迟）', async ({ page }) => {
    await installH5Stubs(page, { delayIncludes: '/hotel-orders/', delayMs: 2500 });
    await page.goto(H5_BASE_URL + '/stay?orderId=' + UUID_ORDER);
    await expect(page.getByTestId('order-status-card')).toBeVisible();
    await expect(page.locator('.ktt-muted').first()).toBeVisible();
    assertA11yClean(await scan(page, 'h5:/stay#order loading 态'), 'h5:/stay#order loading 态');
  });

  test('深链 不存在态 /stay?orderId（KTT_1003）', async ({ page }) => {
    await installH5Stubs(page, { failIncludes: '/hotel-orders/' });
    await page.goto(H5_BASE_URL + '/stay?orderId=' + UUID_ORDER);
    await expect(page.getByTestId('order-status-card')).toBeVisible();
    await expect(page.locator('.ktt-notice').first()).toBeVisible();
    assertA11yClean(await scan(page, 'h5:/stay#order 不存在'), 'h5:/stay#order 不存在');
  });
});

/**
 * admin 登录后页面扫描：走**真实 UI 登录**（LoginPage 表单），后端接口由 page.route 桩替换
 * （浏览器 gate 不依赖真实数据库）。登录口令只用于填写真实表单、且接口被桩拦截不做真实校验，
 * 因此不写入任何真实凭据：优先读环境变量 KTT_A11Y_STAFF_PASSWORD，缺省为非凭据占位串。
 */
const ADMIN_STAFF_PASSWORD = process.env.KTT_A11Y_STAFF_PASSWORD ?? 'not-a-real-credential';

/**
 * 第二批覆盖引入商家角色页，登录桩按用户名派生角色与商家归属。
 * 用户名只是测试内部分支标签：接口被桩拦截，不校验真实凭据，也不写入任何真实账号。
 *  - 'merchant' → merchant_admin + UUID_MERCHANT（/merchant/* 商家角色页）
 *  - 其它（含 'admin'）→ super_admin + null（平台角色页）
 */
const MERCHANT_STAFF_USERNAME = 'merchant';

function loginRoleFor(username: string): 'super_admin' | 'merchant_admin' {
  return username === MERCHANT_STAFF_USERNAME ? 'merchant_admin' : 'super_admin';
}

function loginMerchantIdFor(username: string): string | null {
  return username === MERCHANT_STAFF_USERNAME ? UUID_MERCHANT : null;
}

/**
 * 桩的可注入行为（第四批用来制造「空态 / 错误态 / loading 态」）。
 * 只改变桩自身的响应，不触碰任何真实接口与数据。
 */
interface AdminStubOptions {
  /** 命中该 pathname 后缀的请求直接返回 500（扫错误态）。 */
  failSuffix?: string;
  /** 命中该 pathname 后缀的请求延迟指定毫秒（扫 loading 态）。 */
  delaySuffix?: string;
  delayMs?: number;
  /** /admin/merchants 的关键字等于该值时返回空列表（扫筛选空态）。 */
  emptyQueryMarker?: string;
}

/** admin 只读页面所需的最小接口桩（含登录），不触发任何写操作。 */
async function installAdminStubs(page: Page, options: AdminStubOptions = {}): Promise<void> {
  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();
    if (options.failSuffix && pathname.endsWith(options.failSuffix)) {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'KTT_5000' } }),
      });
      return;
    }
    if (options.delaySuffix && pathname.endsWith(options.delaySuffix)) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs ?? 2000));
    }
    const body = (() => {
      try {
        return (request.postDataJSON() ?? {}) as Record<string, unknown>;
      } catch {
        return {} as Record<string, unknown>;
      }
    })();

    if (pathname.endsWith('/staff/auth/login') && method === 'POST') {
      // 会话迁移（P3-2）：access token 只驻内存；刷新 Cookie 由这里种下，供整页刷新后的静默换取。
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'set-cookie': 'ktt_refresh=a11y-refresh; Path=/; HttpOnly; SameSite=Lax' },
        body: JSON.stringify({
          data: {
            accessToken: 'a11y-token',
            expiresIn: 3600,
            user: {
              staffUserId: UUID_VISITOR,
              username: String(body.username ?? 'admin'),
              displayName: String(body.username ?? 'admin'),
              role: loginRoleFor(String(body.username ?? 'admin')),
              merchantId: loginMerchantIdFor(String(body.username ?? 'admin')),
            },
          },
          meta: { requestId: '99999999-9999-4999-8999-999999999999' },
        }),
      });
      return;
    }
    if (pathname.endsWith('/staff/auth/refresh') && method === 'POST') {
      await route.fulfill(envelope({ accessToken: 'a11y-token-refreshed', expiresIn: 3600 }));
      return;
    }
    if (pathname.endsWith('/events/batch')) {
      await route.fulfill({ status: 202, contentType: 'application/json', body: '{}' });
      return;
    }
    if (pathname.endsWith('/admin/analytics/overview') && method === 'GET') {
      await route.fulfill(
        envelope({
          traffic: { visitors: 100, sessions: 60 },
          funnels: [{ step: 'conversation', count: 40, rate: 0.4 }],
          intents: [{ intent: 'find_hotel', count: 12 }],
          orders: { hotel: 5, shopping: 2 },
          revenue: { gmvFen: 500000, commissionFen: 50000, serviceFeeFen: 10000 },
          topMerchants: [{ merchantId: UUID_MERCHANT, displayName: '边城宾馆', leads: 12 }],
          aggregatedAt: '2026-10-09T10:00:00.000Z',
        }),
      );
      return;
    }
    if (pathname.endsWith('/admin/merchants') && method === 'GET') {
      const keyword = new URL(request.url()).searchParams.get('query');
      if (options.emptyQueryMarker && keyword === options.emptyQueryMarker) {
        await route.fulfill(envelope({ items: [], nextCursor: null, pageSize: 20 }));
        return;
      }
      // manyRows > 1 时生成同构多行（扫「长列表」状态）；默认单行。
      const rows = Array.from({ length: options.manyRows ?? 1 }, (_, index) => ({
        merchantId: index === 0 ? UUID_MERCHANT : String(index).padStart(8, '0') + '-0000-4000-8000-000000000000',
        category: 'hotel',
        displayName: index === 0 ? '边城宾馆' : '边城宾馆 ' + (index + 1),
        summary: '口岸区宾馆',
        addressText: '口岸区 1 号',
        subscriptionPlan: 'priority_199',
        version: 1,
        status: 'active',
      }));
      await route.fulfill(envelope({ items: rows, nextCursor: null, pageSize: 20 }));
      return;
    }
    if (pathname.endsWith('/admin/orders') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            {
              orderId: UUID_ORDER,
              orderNo: 'HT202610090001',
              type: 'hotel',
              merchantId: UUID_MERCHANT,
              status: 'paid',
              totalPayableFen: 25000,
              createdAt: '2026-10-09T10:00:00.000Z',
            },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (pathname.endsWith('/admin/products') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            {
              productId: UUID_PRODUCT,
              sourcePlatform: '1688',
              sourceProductId: 'P-1',
              categoryId: null,
              titleZh: '汽车配件 A',
              sourceUrl: 'https://detail.1688.com/offer/1.html',
              minPriceFen: 1200,
              maxPriceFen: 1500,
              status: 'active',
              lastSyncedAt: '2026-10-09T09:00:00.000Z',
            },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (pathname.endsWith('/admin/conversations') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            {
              conversationId: UUID_CONV,
              visitorId: UUID_VISITOR,
              locale: 'kk-KZ',
              state: 'awaiting_choice',
              status: 'active',
              lastIntent: 'find_hotel',
              startedAt: '2026-10-09T10:00:00.000Z',
            },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (pathname.endsWith('/admin/audit-logs') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            {
              auditLogId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              actorType: 'staff',
              actorId: UUID_VISITOR,
              action: 'admin.merchant.write',
              resourceType: 'merchant',
              resourceId: UUID_MERCHANT,
              requestId: null,
              createdAt: '2026-10-09T10:00:00.000Z',
            },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    // —— 第五批覆盖：会话详情抽屉（/conversations 点行打开）——
    if (/\/admin\/conversations\/[0-9a-f-]{36}$/.test(pathname) && method === 'GET') {
      await route.fulfill(
        envelope({
          conversation: {
            conversationId: UUID_CONV,
            visitorId: UUID_VISITOR,
            locale: 'kk-KZ',
            state: 'awaiting_choice',
            status: 'active',
            startedAt: '2026-10-09T10:00:00.000Z',
          },
          // 组件会直接 detail.data.messages.map(...)，缺字段会抛错 → 抽屉内容整块不渲染。
          messages: [
            {
              messageId: '00000000-0000-4000-8000-00000000a001',
              role: 'visitor',
              redactedText: '（脱敏）想找口岸附近能停车的宾馆',
              createdAt: '2026-10-09T10:00:00.500Z',
            },
          ],
          intentEvents: [
            {
              intent: 'find_hotel',
              confidence: 0.92,
              outcome: 'matched',
              createdAt: '2026-10-09T10:00:01.000Z',
            },
          ],
          linkedOrders: [],
        }),
      );
      return;
    }
    // —— 第二批覆盖：平台角色剩余页（/dispatch）——
    if (pathname.endsWith('/admin/dispatch-tasks') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            {
              dispatchTaskId: UUID_DISPATCH,
              shoppingOrderId: UUID_ORDER,
              status: 'pending',
              assignedMerchantId: null,
              dueAt: '2026-10-12T10:00:00.000Z',
              createdAt: '2026-10-09T10:00:00.000Z',
            },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    // —— 第二批覆盖：商家角色页（/merchant/*）——
    if (pathname.endsWith('/merchant/dispatch-tasks') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            {
              dispatchTaskId: UUID_DISPATCH,
              shoppingOrderId: UUID_ORDER,
              status: 'assigned',
              dueAt: '2026-10-12T10:00:00.000Z',
              createdAt: '2026-10-09T10:00:00.000Z',
            },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (pathname.endsWith('/merchant/hotel/orders') && method === 'GET') {
      await route.fulfill(
        envelope({
          items: [
            {
              orderId: UUID_ORDER,
              orderNo: 'HT202610090001',
              checkIn: '2026-10-12',
              checkOut: '2026-10-14',
              roomCount: 2,
              totalPayableFen: 25000,
              status: 'paid',
              createdAt: '2026-10-09T10:00:00.000Z',
            },
          ],
          nextCursor: null,
          pageSize: 20,
        }),
      );
      return;
    }
    if (pathname.endsWith('/merchant/profile') && method === 'GET') {
      await route.fulfill(
        envelope({
          merchant: {
            merchantId: UUID_MERCHANT,
            category: 'hotel',
            displayName: '边城宾馆',
            addressText: '口岸区 1 号',
            contactPhoneMasked: '186****0000',
            status: 'active',
            verificationStatus: 'verified',
            version: 1,
          },
          translations: [
            {
              locale: 'zh-CN',
              displayName: '边城宾馆',
              summary: '口岸区宾馆',
              addressText: '口岸区 1 号',
              notices: null,
            },
          ],
          subscription: {
            planCode: 'priority_199',
            startsAt: '2026-10-01T00:00:00.000Z',
            endsAt: '2026-11-01T00:00:00.000Z',
            status: 'active',
          },
        }),
      );
      return;
    }
    if (pathname.endsWith('/merchant/dashboard') && method === 'GET') {
      await route.fulfill(
        envelope({ views: 120, leads: 30, effectiveLeads: 18, orders: 6, conversionRate: 0.2 }),
      );
      return;
    }
    // 商家详情：商家角色页共用的只读来源（库存页取 hotelRoomTypes，资料页取 offerings，商家库抽屉取 merchant）。
    if (/\/merchants\/[0-9a-f-]{36}$/.test(pathname) && method === 'GET') {
      await route.fulfill(
        envelope({
          merchant: {
            merchantId: UUID_MERCHANT,
            category: 'hotel',
            displayName: '边城宾馆',
            legalName: '伊犁边城宾馆有限公司',
            addressText: '口岸区 1 号',
            status: 'active',
            version: 1,
          },
          hotelRoomTypes: [
            { roomTypeId: UUID_ROOM, code: 'STD', name: '标准间', basePriceFen: 12000 },
          ],
          offerings: [
            {
              offeringId: UUID_PRODUCT,
              offeringType: 'hotel_room',
              name: '标准间',
              priceFen: 12000,
              status: 'active',
            },
          ],
        }),
      );
      return;
    }
    await route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'KTT_1003' } }),
    });
  });
}

/** 真实 UI 登录：填表 → 提交 → 等后台骨架出现（access token 仅内存，刷新 Cookie 支撑整页刷新后静默恢复）。 */
async function loginAsAdmin(
  page: Page,
  username: string,
  options: AdminStubOptions = {},
): Promise<void> {
  await installAdminStubs(page, options);
  await page.goto(ADMIN_BASE_URL + '/login');
  await expect(page.getByTestId('login-page')).toBeVisible();
  await page.getByTestId('login-username').fill(username);
  await page.getByTestId('login-password').fill(ADMIN_STAFF_PASSWORD);
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('admin-layout')).toBeVisible();
}

test.describe('admin 后台（真实构建产物 + 本地服务）', () => {
  // 桌面视口：admin 面向运营/商家桌面端。
  test.use({ viewport: { width: 1440, height: 900 } });

  test('后台登录页 /login', async ({ page }) => {
    await page.goto(ADMIN_BASE_URL + '/login');
    await expect(page.getByTestId('login-page')).toBeVisible();
    assertA11yClean(await scan(page, 'admin:/login'), 'admin:/login');
  });

  /**
   * 回归守卫：**JSX 注释不得泄漏成页面文本**。
   *
   * 2026-10-12 事故：apps/admin/src/main.tsx 把主题说明写成行注释，但位置落在 <StrictMode>
   * 的 JSX **子节点**上 —— React 把它当文本节点渲染，后台页面顶部因此出现一整段注释文字。
   * 这类问题 axe 不会报（纯文本不构成无障碍违规），只能显式断言。
   * 正确写法：说明写在 JSX 之外，或用花括号包裹的 JSX 注释语法。
   */
  test('后台根组件不泄漏注释文本（回归守卫）', async ({ page }) => {
    await page.goto(ADMIN_BASE_URL + '/login');
    await expect(page.getByTestId('login-page')).toBeVisible();
    const bodyText = await page.locator('body').innerText();
    expect(bodyText, 'JSX 注释泄漏成了页面文本（说明写在了 JSX 子节点位置）').not.toContain('无障碍（P2-5');
    expect(bodyText, 'JSX 注释泄漏成了页面文本').not.toContain('antd 默认 primary');
  });

  // 登录后表格密集页。登录态策略：每个用例 beforeEach 真实 UI 登录（不走 storageState 复用）——
  // page.route 桩是按用例 Context 安装的，复用 storageState 仍要重装桩；每次登录最稳且贴近真实路径。
  const LOGGED_IN_PAGES = [
    // 第一批：平台角色表格密集页
    { testId: 'merchants-page', path: '/merchants', label: 'admin:/merchants', username: 'admin' },
    { testId: 'orders-page', path: '/orders', label: 'admin:/orders', username: 'admin' },
    { testId: 'products-page', path: '/products', label: 'admin:/products', username: 'admin' },
    { testId: 'conversations-page', path: '/conversations', label: 'admin:/conversations', username: 'admin' },
    { testId: 'audit-page', path: '/audit-logs', label: 'admin:/audit-logs', username: 'admin' },
    // 第二批：平台角色剩余页（运营看板 / 代搜派单）
    { testId: 'dashboard-page', path: '/dashboard', label: 'admin:/dashboard', username: 'admin' },
    { testId: 'dispatch-page', path: '/dispatch', label: 'admin:/dispatch', username: 'admin' },
    // 第二批：商家角色页（merchant_admin + 商家归属，走 merchant.* 权限）
    { testId: 'merchant-profile-page', path: '/merchant/profile', label: 'admin:/merchant/profile', username: 'merchant' },
    { testId: 'inventory-page', path: '/merchant/inventory', label: 'admin:/merchant/inventory', username: 'merchant' },
    { testId: 'merchant-orders-page', path: '/merchant/orders', label: 'admin:/merchant/orders', username: 'merchant' },
    { testId: 'merchant-dispatch-page', path: '/merchant/dispatch', label: 'admin:/merchant/dispatch', username: 'merchant' },
    { testId: 'merchant-dashboard-page', path: '/merchant/dashboard', label: 'admin:/merchant/dashboard', username: 'merchant' },
  ] as const;

  for (const target of LOGGED_IN_PAGES) {
    test('登录后页面 ' + target.path + '（表格密集）', async ({ page }) => {
      await loginAsAdmin(page, target.username);
      await page.goto(ADMIN_BASE_URL + target.path);
      await expect(page.getByTestId(target.testId)).toBeVisible();
      assertA11yClean(await scan(page, target.label), target.label);
    });
  }

  /**
   * 第三批：写操作弹窗 / 抽屉。
   * 前两批只扫了列表页，而运营与商家日常真正操作的是这些表单 —— 打开后扫描（**不提交**，
   * 接口全部由只读桩兜底，不会产生任何写请求）。
   */
  interface ModalPage {
    username: string;
    path: string;
    pageTestId: string;
    openTestId: string;
    label: string;
    readyTestId?: string;
    readyText?: string;
    /** 有遮罩的模态：只扫弹窗子树（背后是被遮罩压暗的 inert 内容）。抽屉不设此项。 */
    scanRoot?: string;
  }

  const MODAL_PAGES: readonly ModalPage[] = [
    {
      username: 'admin',
      path: '/merchants',
      pageTestId: 'merchants-page',
      openTestId: 'merchant-create',
      readyTestId: 'merchant-create-name',
      label: 'admin:/merchants#新建商家',
      scanRoot: '.ant-modal-wrap',
    },
    {
      username: 'admin',
      path: '/merchants',
      pageTestId: 'merchants-page',
      openTestId: 'merchant-edit',
      readyTestId: 'merchant-edit-name',
      label: 'admin:/merchants#编辑商家',
      scanRoot: '.ant-modal-wrap',
    },
    {
      username: 'admin',
      path: '/merchants',
      pageTestId: 'merchants-page',
      openTestId: 'merchant-open-' + UUID_MERCHANT,
      readyText: '商家详情',
      label: 'admin:/merchants#商家详情',
    },
    {
      username: 'admin',
      path: '/dispatch',
      pageTestId: 'dispatch-page',
      openTestId: 'dispatch-assign',
      readyTestId: 'assign-merchant-id',
      label: 'admin:/dispatch#指派履约商家',
      scanRoot: '.ant-modal-wrap',
    },
    {
      username: 'admin',
      path: '/orders',
      pageTestId: 'orders-page',
      openTestId: 'order-override-confirm',
      readyTestId: 'override-reason',
      label: 'admin:/orders#强力干预',
      scanRoot: '.ant-modal-wrap',
    },
    {
      username: 'merchant',
      path: '/merchant/profile',
      pageTestId: 'merchant-profile-page',
      openTestId: 'offering-create',
      readyTestId: 'offering-name',
      label: 'admin:/merchant/profile#新建 Offering',
      scanRoot: '.ant-modal-wrap',
    },
  ];

  for (const target of MODAL_PAGES) {
    test('弹窗/抽屉 ' + target.label, async ({ page }) => {
      await loginAsAdmin(page, target.username);
      await page.goto(ADMIN_BASE_URL + target.path);
      await expect(page.getByTestId(target.pageTestId)).toBeVisible();
      await page.getByTestId(target.openTestId).first().click();
      if (target.readyTestId) {
        await expect(page.getByTestId(target.readyTestId)).toBeVisible();
      }
      if (target.readyText) {
        await expect(page.getByText(target.readyText)).toBeVisible();
      }
      assertA11yClean(await scan(page, target.label, target.scanRoot), target.label);
    });
  }

  /**
   * 第四批：需要**交互序列**才能到达的状态 —— 筛选空态 / 错误态 / loading 态 / 二级确认浮层。
   *
   * 说明：本应用的 admin 表格全部是 `pagination={false}` 且没有 sorter（游标式接口 + 无排序 UI），
   * 所以**不存在**「分页 / 排序」可测状态 —— 不构造伪覆盖。
   *
   * 安全：所有用例只读或只打开浮层，**不确认任何写操作**（Popconfirm 只打开、不点确认）。
   */
  const EMPTY_QUERY_MARKER = '__ktt_a11y_no_result__';

  test('状态 筛选空态（/merchants 关键字无结果）', async ({ page }) => {
    await loginAsAdmin(page, 'admin', { emptyQueryMarker: EMPTY_QUERY_MARKER });
    await page.goto(ADMIN_BASE_URL + '/merchants');
    await expect(page.getByTestId('merchants-page')).toBeVisible();
    // Input.Search 的 data-testid 可能落在容器上，用「点击 + 键盘」保证进到真实输入框。
    await page.getByTestId('filter-query').click();
    await page.keyboard.type(EMPTY_QUERY_MARKER);
    await page.keyboard.press('Enter');
    await expect(page.locator('.ant-empty').first()).toBeVisible();
    assertA11yClean(await scan(page, 'admin:/merchants#筛选空态'), 'admin:/merchants#筛选空态');
  });

  test('状态 错误态（/merchants 接口 500）', async ({ page }) => {
    await loginAsAdmin(page, 'admin', { failSuffix: '/admin/merchants' });
    await page.goto(ADMIN_BASE_URL + '/merchants');
    await expect(page.getByTestId('page-error')).toBeVisible();
    assertA11yClean(await scan(page, 'admin:/merchants#错误态'), 'admin:/merchants#错误态');
  });

  test('状态 loading 态（/merchants 响应延迟）', async ({ page }) => {
    await loginAsAdmin(page, 'admin', { delaySuffix: '/admin/merchants', delayMs: 2500 });
    await page.goto(ADMIN_BASE_URL + '/merchants');
    await expect(page.locator('.ant-spin-spinning').first()).toBeVisible();
    assertA11yClean(await scan(page, 'admin:/merchants#loading 态'), 'admin:/merchants#loading 态');
  });

  test('二级确认 /merchants 归档 Popconfirm', async ({ page }) => {
    await loginAsAdmin(page, 'admin');
    await page.goto(ADMIN_BASE_URL + '/merchants');
    await expect(page.getByTestId('merchants-page')).toBeVisible();
    await page.getByTestId('merchant-archive').first().click();
    await expect(page.getByText('确认归档该商家？')).toBeVisible();
    assertA11yClean(await scan(page, 'admin:/merchants#归档确认'), 'admin:/merchants#归档确认');
  });

  test('二级确认 /orders 干预弹窗内 Popconfirm', async ({ page }) => {
    await loginAsAdmin(page, 'admin');
    await page.goto(ADMIN_BASE_URL + '/orders');
    await expect(page.getByTestId('orders-page')).toBeVisible();
    await page.getByTestId('order-override-confirm').first().click();
    await expect(page.getByTestId('override-reason')).toBeVisible();
    await page.getByTestId('override-confirm').click();
    await expect(page.getByText('确认执行 confirm ？')).toBeVisible();
    assertA11yClean(
      await scan(page, 'admin:/orders#干预二次确认', '.ant-modal-wrap'),
      'admin:/orders#干预二次确认',
    );
  });

  /**
   * 第五批：剩余交互序列状态 —— 会话详情抽屉 / 订单 Tabs 切换 / 表单校验报错态 / 长列表。
   * 安全：校验报错用例点「确定」只触发前端校验（validateFields 直接 reject，**不发出任何请求**）。
   */
  test('抽屉 /conversations 会话详情', async ({ page }) => {
    await loginAsAdmin(page, 'admin');
    await page.goto(ADMIN_BASE_URL + '/conversations');
    await expect(page.getByTestId('conversations-page')).toBeVisible();
    await page.locator('.ant-table-row').first().click();
    // 「意图事件」同时出现在描述项标签与标题中，用 role 精确定位避免 strict 冲突。
    await expect(page.getByRole('heading', { name: '意图事件' })).toBeVisible();
    assertA11yClean(await scan(page, 'admin:/conversations#会话详情'), 'admin:/conversations#会话详情');
  });

  test('Tabs /orders 切换到代搜订单', async ({ page }) => {
    await loginAsAdmin(page, 'admin');
    await page.goto(ADMIN_BASE_URL + '/orders');
    await expect(page.getByTestId('orders-page')).toBeVisible();
    await page.getByRole('tab', { name: '代搜订单' }).click();
    await expect(page.getByRole('tab', { name: '代搜订单' })).toHaveAttribute('aria-selected', 'true');
    assertA11yClean(await scan(page, 'admin:/orders#代搜订单 Tab'), 'admin:/orders#代搜订单 Tab');
  });

  test('校验报错态 /merchants 新建商家（必填未填）', async ({ page }) => {
    await loginAsAdmin(page, 'admin');
    await page.goto(ADMIN_BASE_URL + '/merchants');
    await expect(page.getByTestId('merchants-page')).toBeVisible();
    await page.getByTestId('merchant-create').click();
    await expect(page.getByTestId('merchant-create-name')).toBeVisible();
    await page.locator('.ant-modal-footer button.ant-btn-primary').click();
    await expect(page.locator('.ant-form-item-explain-error').first()).toBeVisible();
    // 弹窗淡入/校验报错展开都是过渡；等它收敛后再取色，否则会读到半透明混合色（假违规）。
    await settleWithin(page.locator('.ant-modal-wrap'));
    assertA11yClean(
      await scan(page, 'admin:/merchants#校验报错态', '.ant-modal-wrap'),
      'admin:/merchants#校验报错态',
    );
  });

  test('长列表 /merchants 40 行', async ({ page }) => {
    await loginAsAdmin(page, 'admin', { manyRows: 40 });
    await page.goto(ADMIN_BASE_URL + '/merchants');
    await expect(page.getByTestId('merchants-page')).toBeVisible();
    await expect(page.locator('.ant-table-row')).toHaveCount(40);
    assertA11yClean(await scan(page, 'admin:/merchants#长列表 40 行'), 'admin:/merchants#长列表 40 行');
  });
});

test.describe('扫描器自证（防空跑）', () => {
  test('注入已知缺陷（无 alt 图片）时 axe 必须报红', async ({ page }) => {
    await installH5Stubs(page);
    await page.goto(H5_BASE_URL + '/');
    await expect(page.getByTestId('home-page')).toBeVisible();
    await page.evaluate(() => {
      const img = document.createElement('img');
      img.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=';
      img.id = 'a11y-injected-defect';
      document.body.appendChild(img);
    });
    const results = await scan(page, 'selfcheck:injected-image-alt');
    const ids = results.violations.map((v) => v.id);
    console.log('[a11y] 自证：注入无 alt 图片后命中的规则 = ' + (ids.join(', ') || '(none)'));
    expect(ids, 'axe 必须检出故意注入的 image-alt 缺陷（证明扫描真实执行）').toContain('image-alt');
  });
});
