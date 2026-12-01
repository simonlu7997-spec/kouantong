import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
const amapErrors = [];
page.on('console', (m) => { if (/amap|INVALID_USER_DOMAIN|10006/i.test(m.text())) amapErrors.push(m.text().slice(0, 160)); });
await page.goto('http://127.0.0.1:3401/stay', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1200);
await page.getByTestId('hotel-search').click();
await page.waitForTimeout(4000);
const s = await page.evaluate(() => ({
  cards: document.querySelectorAll('[data-testid="hotel-results"] li').length,
  mapCanvas: Boolean(document.querySelector('[data-testid="hotel-map-canvas"]')),
  mapLoading: Boolean(document.querySelector('[data-testid="hotel-map-loading"]')),
  mapDegraded: Boolean(document.querySelector('[data-testid="hotel-map-degraded"]')),
  degradedText: document.querySelector('[data-testid="hotel-map-degraded"]')?.textContent ?? null,
}));
fs.writeFileSync('/tmp/stay3.log', JSON.stringify({ ...s, amapErrors }, null, 1));
await page.screenshot({ path: '/tmp/stay-3results.png' });
await browser.close();
