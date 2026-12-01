import { defineConfig, devices } from '@playwright/test';

/**
 * E2E 配置（ARCH_SPEC §3：Playwright；§10.6 H5 360×800 视口）。
 *
 * h5 项目用本地静态服务器提供 apps/h5/dist（同源 /api 反代到 127.0.0.1:3100）。
 * E2E 用例通过 page.route 拦截 §7.3 接口，无需真实数据库。
 */
const H5_PORT = 4301;
const H5_BASE_URL = 'http://127.0.0.1:' + String(H5_PORT);
// 后台预览独立端口（§10.6 / Task 22）；API 仍反代到 127.0.0.1:3100。
// 测试 harness 用**独立端口**，不占用生产后台端口 3402：
// com.kouantong.admin（launchd 常驻）就监听 3402，若这里也用 3402，两者会互相干扰
// （实测会让 axe 扫到被遮罩压暗的页面 → 误报 color-contrast）。
const ADMIN_PORT = 4402;
const ADMIN_BASE_URL = 'http://127.0.0.1:' + String(ADMIN_PORT);

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'h5',
      testMatch: /h5(-detail-pages)?\.spec\.ts/,
      use: {
        ...devices['Pixel 5'],
        channel: 'chrome',
        baseURL: H5_BASE_URL,
        viewport: { width: 360, height: 800 },
        launchOptions: {
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
        permissions: ['microphone'],
      },
    },
    {
      name: 'admin',
      // 运营后台用例：主 spec + 推广投放专项（admin-promotions.spec.ts）。
      testMatch: /admin(-promotions)?\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], channel: 'chrome', baseURL: ADMIN_BASE_URL },
    },
    {
      // Task 23 埋点链路（H5 上报 + 后台看板）；默认后台 baseURL，H5 用例显式导航 H5_BASE_URL。
      name: 'analytics',
      testMatch: /analytics\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], channel: 'chrome', baseURL: ADMIN_BASE_URL },
    },
    {
      // P2-5 第二层无障碍 gate：真实浏览器 + axe-core 扫描（tests/e2e/a11y.spec.ts）。
      // 视口/设备在 spec 内按 describe 用 test.use 覆盖（H5 用移动视口、admin 用桌面视口）。
      name: 'a11y',
      testMatch: /a11y\.spec\.ts/,
      use: { channel: 'chrome' },
    },
  ],
  webServer: [
    {
      command:
        'node apps/h5/scripts/serve.mjs --port ' +
        String(H5_PORT) +
        ' --dir dist --api http://127.0.0.1:3100',
      url: H5_BASE_URL + '/',
      reuseExistingServer: true,
      timeout: 30_000,
    },
    {
      command:
        'node apps/admin/scripts/serve.mjs --port ' +
        String(ADMIN_PORT) +
        ' --dir dist --api http://127.0.0.1:3100',
      url: ADMIN_BASE_URL + '/',
      reuseExistingServer: true,
      timeout: 30_000,
    },
  ],
});
