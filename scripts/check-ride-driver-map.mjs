import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const demo = JSON.parse(fs.readFileSync('/tmp/ride-demo.json', 'utf8'));
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const [name, value] = demo.cookie.split('=');
await context.addCookies([{ name, value: decodeURIComponent(value), domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/ride?rideId=' + demo.rideId, { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(4000);
const s = await page.evaluate(() => ({
  secondMap: Boolean(document.querySelector('[data-testid="ride-track"]')),
  trackStatus: document.querySelector('[data-testid="ride-track-status"]')?.textContent?.trim() ?? null,
  driverChip: Boolean(document.querySelector('[data-testid="ride-fleet-map-driver"]')),
  mapCanvas: Boolean(document.querySelector('[data-testid="ride-fleet-map-canvas"]')),
  vehicleCard: Boolean(document.querySelector('[data-testid="ride-vehicle"]')),
  plate: document.querySelector('[data-testid="ride-vehicle-plate"]')?.textContent?.trim() ?? null,
}));
fs.writeFileSync('/tmp/ride-driver-map.log', JSON.stringify(s, null, 1));
await page.screenshot({ path: '/tmp/ride-driver-map.png', fullPage: true });
await browser.close();
