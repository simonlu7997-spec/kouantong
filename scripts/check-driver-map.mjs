import { chromium } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
  locale: 'zh-CN',
  geolocation: { latitude: 44.2172, longitude: 80.4165 },
  permissions: ['geolocation'],
});
const page = await context.newPage();
const out = { steps: [] };
await page.goto('http://127.0.0.1:3402/driver/login', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.fill('[data-testid="driver-account"]', '新FTEST01');
await page.fill('[data-testid="driver-password"]', 'Test!2026');
await page.click('[data-testid="driver-login-submit"]');
await page.waitForTimeout(3000);
out.steps.push({ afterLogin: page.url() });
const rows = await page.locator('[data-testid^="driver-map-"]').count();
out.rowsWithMap = rows;
if (rows > 0) {
  await page.locator('[data-testid^="driver-map-"]').first().click();
  await page.waitForTimeout(5000);
  out.modal = await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="driver-location-map-canvas"]');
    const markers = Array.from(document.querySelectorAll('.amap-marker')).map((el) => el.getAttribute('title') ?? '');
    const tag = (sel) => document.querySelector(sel)?.textContent?.trim() ?? null;
    return {
      canvas: canvas ? Math.round(canvas.getBoundingClientRect().width) + 'x' + Math.round(canvas.getBoundingClientRect().height) : null,
      markers,
      passengerTag: tag('[data-testid="driver-location-map-passenger"]'),
      driverTag: tag('[data-testid="driver-location-map-driver"]'),
      enableLink: Boolean(document.querySelector('[data-testid="driver-location-enable"]')),
    };
  });
  await page.screenshot({ path: '/tmp/driver-map.png', fullPage: false });
}
fs.writeFileSync('/tmp/driver-map-check.json', JSON.stringify(out, null, 1));
await browser.close();
