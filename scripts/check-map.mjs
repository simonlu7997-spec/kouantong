import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
const csp = [];
page.on('console', (m) => { if (/Content Security Policy|CSP/i.test(m.text())) csp.push(m.text().slice(0, 140)); });
await page.goto('http://127.0.0.1:3401/stay', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1200);
await page.getByTestId('hotel-search').click();
await page.waitForTimeout(5000);
const s = await page.evaluate(() => {
  const canvas = document.querySelector('[data-testid="hotel-map-canvas"]');
  const imgs = canvas ? canvas.querySelectorAll('img').length : 0;
  return {
    cards: document.querySelectorAll('[data-testid="hotel-results"] li').length,
    mapCanvas: Boolean(canvas),
    canvasSize: canvas ? [canvas.clientWidth, canvas.clientHeight] : null,
    tileImages: imgs,
    loading: Boolean(document.querySelector('[data-testid="hotel-map-loading"]')),
  };
});
fs.writeFileSync('/tmp/mapcheck.log', JSON.stringify({ ...s, csp }, null, 1));
await page.screenshot({ path: '/tmp/stay-map.png' });
await browser.close();
