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
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'domcontentloaded' });
const probe = await page.evaluate(() => new Promise((resolve) => {
  if (!navigator.geolocation) return resolve({ ok: false, reason: 'no geolocation api' });
  navigator.geolocation.getCurrentPosition(
    (p) => resolve({ ok: true, lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
    (e) => resolve({ ok: false, code: e.code, message: e.message }),
    { enableHighAccuracy: true, timeout: 8000 },
  );
}));
const perm = await context.grantPermissions(['geolocation'], { origin: 'http://127.0.0.1:3401' }).then(() => 'granted-again').catch((e) => 'err:' + e.message);
fs.writeFileSync('/tmp/geo-probe.json', JSON.stringify({ probe, perm, origin: await page.evaluate(() => location.origin), secure: await page.evaluate(() => window.isSecureContext) }, null, 1));
await browser.close();
