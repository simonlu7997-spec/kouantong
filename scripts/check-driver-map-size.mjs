import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const out = {};
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN', geolocation: { latitude: 44.2172, longitude: 80.4165 }, permissions: ['geolocation'] });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3402/driver/login', { waitUntil: 'domcontentloaded', timeout: 25000 });
await page.fill('[data-testid="driver-account"]', '新FTEST01');
await page.fill('[data-testid="driver-password"]', 'KttDriver2026');
await page.evaluate(() => document.querySelector('form')?.requestSubmit());
await page.waitForURL('**/driver/rides', { timeout: 20000 }).catch(() => null);
await page.waitForTimeout(4000);
out.admin = await page.evaluate(() => {
  const g = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { w: Math.round(b.width), h: Math.round(b.height) };
  };
  return { wrap: g('[data-testid="driver-location-map"]'), canvas: g('[data-testid="driver-location-map-canvas"]'), viewport: window.innerWidth + 'x' + window.innerHeight };
});
await page.screenshot({ path: '/tmp/driver-map-size.png' });
await browser.close();

// 出行页同视口对照
const browser2 = await chromium.launch({ channel: 'chrome' });
const ctx2 = await browser2.newContext({ ...devices['iPhone 13'], locale: 'zh-CN', geolocation: { latitude: 44.2186, longitude: 80.4152 }, permissions: ['geolocation'] });
const p2 = await ctx2.newPage();
await p2.goto('http://127.0.0.1:3401/ride', { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
await p2.waitForTimeout(3500);
out.ride = await p2.evaluate(() => {
  const g = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { w: Math.round(b.width), h: Math.round(b.height) };
  };
  return { wrap: g('[data-testid="ride-fleet-map"]'), canvas: g('[data-testid="ride-fleet-map-canvas"]'), viewport: window.innerWidth + 'x' + window.innerHeight };
});
await browser2.close();
fs.writeFileSync('/tmp/map-size-compare.json', JSON.stringify(out, null, 1));
