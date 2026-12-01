import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const LOG = '/tmp/inv4.log';
const log = (m) => fs.appendFileSync(LOG, m + '\n');
fs.writeFileSync(LOG, '');
try {
  const browser = await chromium.launch({ channel: 'chrome' });
  const context = await browser.newContext({ ...devices['Desktop Chrome'], locale: 'zh-CN' });
  const page = await context.newPage();
  page.on('response', async (r) => {
    const u = r.url();
    if (u.includes('/merchants/')) log('RESP ' + r.status() + ' ' + u.split('3402')[1]);
  });
  await page.goto('http://127.0.0.1:3402/login', { waitUntil: 'domcontentloaded' });
  await page.getByTestId('login-username').fill('admin');
  await page.getByTestId('login-password').fill('DevStaff!2026');
  await page.getByTestId('login-submit').click();
  await page.waitForTimeout(2000);
  await page.goto('http://127.0.0.1:3402/merchant/inventory', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  // 在商家下拉里搜索「银都」
  await page.getByTestId('inventory-merchant').click();
  await page.waitForTimeout(500);
  const search = page.locator('[data-testid="inventory-merchant"] input').first();
  await search.fill('银都');
  await page.waitForTimeout(900);
  const hits = await page.locator('.ant-select-item-option').allTextContents();
  log('search hits: ' + hits.join(' | '));
  if (hits.length > 0) await page.locator('.ant-select-item-option').first().click();
  await page.waitForTimeout(2000);
  log('roomType placeholder/text=' + (await page.getByTestId('inventory-room-type').textContent()));
  await page.getByTestId('inventory-room-type').click();
  await page.waitForTimeout(900);
  const roomOpts = await page.locator('.ant-select-item-option').allTextContents();
  log('room options=' + roomOpts.length + ' :: ' + roomOpts.slice(0, 5).join(' | '));
  await page.screenshot({ path: '/tmp/inventory-ok.png', fullPage: false });
  await browser.close();
} catch (e) {
  log('ERROR ' + (e instanceof Error ? e.message.slice(0, 300) : String(e)));
}
