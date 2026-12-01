import { chromium, devices } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['Desktop Chrome'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3402/login', { waitUntil: 'networkidle' }).catch(() => {});
await page.getByTestId('login-username').fill('admin');
await page.getByTestId('login-password').fill('DevStaff!2026');
await page.getByTestId('login-submit').click();
await page.waitForTimeout(2500);
await page.goto('http://127.0.0.1:3402/merchant/inventory', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1500);
const before = await page.evaluate(() => ({
  hasPage: Boolean(document.querySelector('[data-testid="inventory-page"]')),
  hasMerchantPicker: Boolean(document.querySelector('[data-testid="inventory-merchant"]')),
}));
// 选酒店
await page.getByTestId('inventory-merchant').click();
await page.waitForTimeout(600);
await page.keyboard.type('银都');
await page.waitForTimeout(900);
await page.keyboard.press('Enter');
await page.waitForTimeout(1500);
// 打开房型下拉统计选项
await page.getByTestId('inventory-room-type').click();
await page.waitForTimeout(800);
const after = await page.evaluate(() => {
  const opts = Array.from(document.querySelectorAll('.ant-select-item-option')).map((el) => el.textContent);
  return { optionCount: opts.length, options: opts.slice(0, 5) };
});
await page.screenshot({ path: '/tmp/inventory-fixed.png' });
console.log(JSON.stringify({ before, after }, null, 1));
await browser.close();
