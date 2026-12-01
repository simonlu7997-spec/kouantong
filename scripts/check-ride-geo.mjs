import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({
  ...devices['iPhone 13'],
  locale: 'zh-CN',
  geolocation: { latitude: 44.2186, longitude: 80.4152 },
  permissions: ['geolocation'],
});
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/ride', { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(4500);
const out = await page.evaluate(() => {
  const markers = Array.from(document.querySelectorAll('.amap-marker')).map((el) => el.getAttribute('title') ?? el.textContent?.slice(0, 8) ?? '');
  return {
    bundle: Array.from(document.querySelectorAll('script[src]')).map((s) => s.getAttribute('src')).filter(Boolean).join(','),
    mapReady: Boolean(document.querySelector('[data-testid="ride-fleet-map-canvas"]')),
    markers,
    hasMyLocationChip: Array.from(document.querySelectorAll('[data-testid="ride-fleet-map"] .meta-9')).map((e) => e.textContent?.trim()),
    geoEnableBtn: Boolean(document.querySelector('[data-testid="ride-fleet-map-geo-enable"]')),
    vehicleCount: document.querySelector('[data-testid="ride-fleet-map-count"]')?.textContent?.trim() ?? null,
  };
});
fs.writeFileSync('/tmp/ride-geo-local.json', JSON.stringify(out, null, 1));
await page.screenshot({ path: '/tmp/ride-geo-local.png', fullPage: false });
await browser.close();
