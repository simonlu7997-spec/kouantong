import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const LOG = '/tmp/inv3.log';
const log = (m) => fs.appendFileSync(LOG, m + '\n');
fs.writeFileSync(LOG, '');
try {
  const browser = await chromium.launch({ channel: 'chrome' });
  const context = await browser.newContext({ ...devices['Desktop Chrome'], locale: 'zh-CN' });
  const page = await context.newPage();
  page.on('response', async (r) => {
    const u = r.url();
    if (u.includes('/merchants/') || u.includes('/admin/merchants')) log('RESP ' + r.status() + ' ' + u.split('3402')[1]);
  });
  page.on('pageerror', (e) => log('PAGEERROR ' + e.message.slice(0, 200)));

  await page.goto('http://127.0.0.1:3402/login', { waitUntil: 'domcontentloaded' });
  log('login page loaded');
  await page.getByTestId('login-username').fill('admin');
  await page.getByTestId('login-password').fill('DevStaff!2026');
  await page.getByTestId('login-submit').click();
  await page.waitForTimeout(2000);
  log('logged in, url=' + page.url());
  await page.goto('http://127.0.0.1:3402/merchant/inventory', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  log('inventory page, hasPicker=' + (await page.locator('[data-testid="inventory-merchant"]').count()));
  await page.getByTestId('inventory-merchant').click();
  await page.waitForTimeout(800);
  log('picker options=' + (await page.locator('.ant-select-item-option').count()));
  const opts = await page.locator('.ant-select-item-option').allTextContents();
  log('first options: ' + opts.slice(0, 3).join(' | '));
  if (opts.length > 0) await page.locator('.ant-select-item-option').first().click();
  await page.waitForTimeout(2000);
  log('after pick, roomType text=' + (await page.getByTestId('inventory-room-type').textContent()));
  await page.getByTestId('inventory-room-type').click();
  await page.waitForTimeout(1000);
  const roomOpts = await page.locator('.ant-select-item-option').allTextContents();
  log('room options=' + roomOpts.length + ' :: ' + roomOpts.slice(0, 4).join(' | '));
  await browser.close();
} catch (e) {
  log('ERROR ' + (e instanceof Error ? e.message.slice(0, 300) : String(e)));
}
