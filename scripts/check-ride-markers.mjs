import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const demo = JSON.parse(fs.readFileSync('/tmp/ride-demo.json', 'utf8'));
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const [name, value] = demo.cookie.split('=');
await context.addCookies([{ name, value: decodeURIComponent(value), domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/ride?rideId=' + demo.rideId, { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(4500);
const s = await page.evaluate(() => {
  const canvas = document.querySelector('[data-testid="ride-fleet-map-canvas"]');
  const html = canvas ? canvas.innerHTML : '';
  return {
    markerNodes: canvas ? canvas.querySelectorAll('.amap-marker').length : 0,
    greenDriver: html.includes('#1F9D55'),
    blueUser: html.includes('#0F5C88'),
    lightVehicles: html.includes('#7FB2D0'),
  };
});
fs.writeFileSync('/tmp/ride-marker.log', JSON.stringify(s, null, 1));
await page.screenshot({ path: '/tmp/ride-marker.png', fullPage: true });
await browser.close();
