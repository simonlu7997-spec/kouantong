import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const LOG = '/tmp/stay-query.log';
fs.writeFileSync(LOG, '');
const log = (m) => fs.appendFileSync(LOG, m + '\n');
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
page.on('response', async (r) => {
  if (r.url().includes('/hotels/availability')) {
    let body = '';
    try { body = (await r.text()).slice(0, 300); } catch { /* 忽略读取失败 */ }
    log('RESP ' + r.status() + ' ' + decodeURIComponent(r.url().split('/api/v1')[1] || ''));
    log('BODY ' + body);
  }
});
page.on('pageerror', (e) => log('PAGEERROR ' + e.message.slice(0, 200)));
await page.goto('http://127.0.0.1:3401/stay', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1200);
await page.getByTestId('hotel-search').click();
await page.waitForTimeout(3000);
const state = await page.evaluate(() => ({
  results: document.querySelectorAll('[data-testid="hotel-results"] li').length,
  notice: Array.from(document.querySelectorAll('.ktt-notice')).map((el) => el.textContent),
  dates: {
    in: document.querySelector('[data-testid="hotel-checkin"]')?.value,
    out: document.querySelector('[data-testid="hotel-checkout"]')?.value,
  },
  guests: document.querySelector('[data-testid="hotel-guests"]')?.value,
  rooms: document.querySelector('[data-testid="hotel-rooms"]')?.value,
  roomType: document.querySelector('[data-testid="hotel-room-type"]')?.value,
}));
log('STATE ' + JSON.stringify(state));
await browser.close();
console.log('done');
