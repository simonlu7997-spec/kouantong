import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const LOG = '/tmp/stay-dup.log';
fs.writeFileSync(LOG, '');
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/stay', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1200);
await page.getByTestId('hotel-search').click();
await page.waitForTimeout(4000);
const s = await page.evaluate(() => ({
  mapSection: Boolean(document.querySelector('[data-testid="hotel-map"]')),
  mapMarkerList: Boolean(document.querySelector('[data-testid="hotel-map-markers"]')),
  detailCards: document.querySelectorAll('[data-testid="hotel-results"] li').length,
  mapStatus: {
    canvas: Boolean(document.querySelector('[data-testid="hotel-map-canvas"]')),
    loading: Boolean(document.querySelector('[data-testid="hotel-map-loading"]')),
    degraded: Boolean(document.querySelector('[data-testid="hotel-map-degraded"]')),
  },
}));
fs.writeFileSync(LOG, JSON.stringify(s, null, 1));
await page.screenshot({ path: '/tmp/stay-nodup.png' });
await browser.close();
