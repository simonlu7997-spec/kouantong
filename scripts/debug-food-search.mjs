import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const LOG = '/tmp/food-search.log';
fs.writeFileSync(LOG, '');
const log = (m) => fs.appendFileSync(LOG, m + '\n');
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
page.on('response', async (r) => {
  if (r.url().includes('/merchants?')) {
    let body = '';
    try { body = (await r.text()).slice(0, 120); } catch { /* 忽略读取失败 */ }
    log('RESP ' + r.status() + ' ' + decodeURIComponent(r.url().split('/api/v1')[1] || ''));
    log('   BODY ' + body);
  }
});
await page.goto('http://127.0.0.1:3401/stay?segment=food', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2000);
log('--- typing ---');
await page.getByTestId('food-search-input').fill('抓饭');
await page.waitForTimeout(300);
await page.getByTestId('food-search-btn').click();
await page.waitForTimeout(2500);
const s = await page.evaluate(() => ({
  value: document.querySelector('[data-testid="food-search-input"]')?.value,
  restaurants: document.querySelectorAll('[data-testid="food-restaurants"] li').length,
  leisure: document.querySelectorAll('[data-testid="food-leisure"] li').length,
  names: Array.from(document.querySelectorAll('[data-testid="food-restaurants"] .strong-12, [data-testid="food-leisure"] .strong-12')).map((e) => e.textContent).slice(0, 6),
}));
log('STATE ' + JSON.stringify(s));
await browser.close();
console.log('done');
