import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN', permissions: [] });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/ride', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(3500);
const s = await page.evaluate(() => ({
  map: Boolean(document.querySelector('[data-testid="ride-fleet-map"]')),
  mapCanvas: Boolean(document.querySelector('[data-testid="ride-fleet-map-canvas"]')),
  mapLoading: Boolean(document.querySelector('[data-testid="ride-fleet-map-loading"]')),
  countChip: document.querySelector('[data-testid="ride-fleet-map-count"]')?.textContent?.trim() ?? null,
  origin: Boolean(document.querySelector('[data-testid="ride-origin"]')),
  destination: Boolean(document.querySelector('[data-testid="ride-destination"]')),
  phone: Boolean(document.querySelector('[data-testid="ride-phone"]')),
  useMyLocation: Boolean(document.querySelector('[data-testid="ride-use-my-location"]')),
  pickOrigin: Boolean(document.querySelector('[data-testid="ride-pick-origin"]')),
  pickDestination: Boolean(document.querySelector('[data-testid="ride-pick-destination"]')),
  submit: Boolean(document.querySelector('[data-testid="ride-submit"]')),
  ad: document.querySelector('[data-testid="ride-ad"]')?.textContent?.slice(0, 40) ?? null,
}));
fs.writeFileSync('/tmp/ride-layout.log', JSON.stringify(s, null, 1));
await page.screenshot({ path: '/tmp/ride-page.png', fullPage: true });
await browser.close();
