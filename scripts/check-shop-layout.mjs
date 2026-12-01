import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const LOG = '/tmp/shop-layout.log';
fs.writeFileSync(LOG, '');
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/shop', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1500);
await page.getByTestId('shopping-input').fill('运动鞋 42 码');
await page.getByTestId('shopping-search').click();
await page.waitForTimeout(4000);
const s = await page.evaluate(() => {
  const order = [];
  const nodes = document.querySelectorAll('.bx-app .content > *');
  nodes.forEach((el, i) => {
    const id = el.getAttribute('data-testid') || el.className.split(' ')[0];
    order.push(i + ':' + id);
  });
  return {
    order,
    requests: document.querySelectorAll('[data-testid="shopping-requests"] li').length,
    quotes: document.querySelectorAll('[data-testid="shopping-quotes"] li').length,
    ad: Boolean(document.querySelector('[data-testid="shop-ad"]')),
    adText: document.querySelector('[data-testid="shop-ad"]')?.textContent?.slice(0, 50) ?? null,
  };
});
fs.writeFileSync(LOG, JSON.stringify(s, null, 1));
await page.screenshot({ path: '/tmp/shop-layout.png', fullPage: true });
await browser.close();
