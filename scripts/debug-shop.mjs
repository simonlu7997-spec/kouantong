import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const LOG = '/tmp/shop-debug.log';
fs.writeFileSync(LOG, '');
const log = (m) => fs.appendFileSync(LOG, m + '\n');
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
page.on('request', (r) => { if (r.url().includes('/shopping')) log('REQ ' + r.method() + ' ' + r.url().split('/api/v1')[1]); });
page.on('response', async (r) => {
  if (r.url().includes('/shopping')) {
    let b = ''; try { b = (await r.text()).slice(0, 160); } catch { /* 忽略读取失败 */ }
    log('RESP ' + r.status() + ' ' + r.url().split('/api/v1')[1] + ' -> ' + b);
  }
});
page.on('pageerror', (e) => log('PAGEERROR ' + e.message.slice(0, 160)));
await page.goto('http://127.0.0.1:3401/shop', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1200);
await page.getByTestId('shopping-input').fill('运动鞋 42 码');
log('input value=' + await page.getByTestId('shopping-input').inputValue());
await page.getByTestId('shopping-search').click();
await page.waitForTimeout(5000);
const s = await page.evaluate(() => ({
  notice: document.querySelector('.ktt-notice')?.textContent ?? null,
  quotes: document.querySelectorAll('[data-testid="shopping-quotes"] li').length,
  reqs: document.querySelectorAll('[data-testid="shopping-requests"] li').length,
}));
log('STATE ' + JSON.stringify(s));
await browser.close();
