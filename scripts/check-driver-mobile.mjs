import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const out = { step: 'start' };
const save = () => fs.writeFileSync('/tmp/driver-mobile2.json', JSON.stringify(out, null, 1));
save();
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN', geolocation: { latitude: 44.2172, longitude: 80.4165 }, permissions: ['geolocation'] });
const page = await context.newPage();
try {
  await page.goto('http://127.0.0.1:3402/driver/login', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.fill('[data-testid="driver-account"]', '新FTEST01');
  await page.fill('[data-testid="driver-password"]', 'KttDriver2026');
  out.step = 'filled'; save();
  await page.evaluate(() => document.querySelector('form')?.requestSubmit());
  out.step = 'submitted'; save();
  await page.waitForURL('**/driver/rides', { timeout: 20000 }).catch(() => null);
  out.urlAfter = page.url();
  await page.waitForTimeout(4000);
  out.layout = await Promise.race([
    page.evaluate(() => {
      const box = (el) => (el ? Math.round(el.getBoundingClientRect().top) + '/' + Math.round(el.getBoundingClientRect().height) : null);
      const map = document.querySelector('[data-testid="driver-console-map"]');
      const canvas = document.querySelector('[data-testid="driver-location-map-canvas"]');
      const list = document.querySelector('[data-testid="driver-rides-list"]');
      return {
        viewport: window.innerWidth + 'x' + window.innerHeight,
        mapBox: box(map),
        canvasBox: box(canvas),
        listTop: list ? Math.round(list.getBoundingClientRect().top) : null,
        cards: document.querySelectorAll('[data-testid^="driver-ride-"]').length,
        markers: Array.from(document.querySelectorAll('.amap-marker')).map((el) => el.getAttribute('title') ?? ''),
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      };
    }),
    new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 12000)),
  ]);
  out.step = 'measured'; save();
  await page.screenshot({ path: '/tmp/driver-mobile2.png', fullPage: false });
  out.step = 'done';
} catch (error) {
  out.step = 'failed';
  out.error = String(error).slice(0, 300);
}
save();
await browser.close();
