import { chromium, devices } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['Desktop Chrome'], locale: 'zh-CN' });
const page = await context.newPage();
const reqs = [];
page.on('response', async (r) => {
  const u = r.url();
  if (u.includes('/merchants/') || u.includes('/admin/merchants')) {
    let body = '';
    try { body = (await r.text()).slice(0, 160); } catch { /* 忽略读取失败 */ }
    reqs.push(r.status() + ' ' + u.replace('http://127.0.0.1:3402', '') + ' -> ' + body);
  }
});
await page.goto('http://127.0.0.1:3402/login', { waitUntil: 'networkidle' }).catch(() => {});
await page.getByTestId('login-username').fill('admin');
await page.getByTestId('login-password').fill('DevStaff!2026');
await page.getByTestId('login-submit').click();
await page.waitForTimeout(2500);
await page.goto('http://127.0.0.1:3402/merchant/inventory', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1500);
// 正确打开 antd Select 并在内部输入框输入
await page.getByTestId('inventory-merchant').click();
await page.waitForTimeout(500);
const input = page.locator('[data-testid="inventory-merchant"] input').first();
await input.fill('银都');
await page.waitForTimeout(900);
const optCount = await page.locator('.ant-select-item-option').count();
if (optCount > 0) await page.locator('.ant-select-item-option').first().click();
await page.waitForTimeout(1800);
const state = await page.evaluate(() => {
  const sel = document.querySelector('[data-testid="inventory-merchant"]');
  const rt = document.querySelector('[data-testid="inventory-room-type"]');
  return {
    merchantText: sel?.textContent?.trim().slice(0, 40) ?? null,
    roomDisabled: rt?.className?.includes('disabled') ?? null,
    roomPlaceholder: rt?.textContent?.trim().slice(0, 30) ?? null,
  };
});
await page.getByTestId('inventory-room-type').click();
await page.waitForTimeout(800);
const after = await page.evaluate(() => {
  const opts = Array.from(document.querySelectorAll('.ant-select-item-option')).map((el) => el.textContent);
  return { optionCount: opts.length, options: opts.slice(0, 5) };
});
console.log(JSON.stringify({ state, after, reqs }, null, 1));
await browser.close();
