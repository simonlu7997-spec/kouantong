import { chromium } from '@playwright/test';
import fs from 'node:fs';
const out = { cases: [] };
const PW = process.env.KTT_TEMP_DRIVER_PW || 'KttDriver2026';
const viewports = [
  { name: 'portrait', width: 390, height: 664 },
  { name: 'landscape', width: 844, height: 390 },
  { name: 'desktop', width: 1440, height: 900 },
];
const browser = await chromium.launch({ channel: 'chrome' });
for (const vp of viewports) {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: 'zh-CN', geolocation: { latitude: 44.2172, longitude: 80.4165 }, permissions: ['geolocation'] });
  const page = await context.newPage();
  try {
    await page.goto('http://127.0.0.1:3402/driver/login', { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.fill('[data-testid="driver-account"]', '新FTEST01');
    await page.fill('[data-testid="driver-password"]', PW);
    await page.evaluate(() => document.querySelector('form')?.requestSubmit());
    await page.waitForURL('**/driver/rides', { timeout: 20000 }).catch(() => null);
    await page.waitForTimeout(4000);
    const dims = await page.evaluate(() => {
      const g = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { w: Math.round(b.width), h: Math.round(b.height) };
      };
      return {
        section: g('[data-testid="driver-console-map"]'),
        wrap: g('[data-testid="driver-location-map"]'),
        canvas: g('[data-testid="driver-location-map-canvas"]'),
        amap: g('.amap-container'),
      };
    });
    out.cases.push({ name: vp.name, viewport: vp.width + 'x' + vp.height, ...dims });
  } catch (error) {
    out.cases.push({ name: vp.name, error: String(error).slice(0, 120) });
  }
  await context.close();
}
await browser.close();
fs.writeFileSync('/tmp/map-viewports.json', JSON.stringify(out, null, 1));
