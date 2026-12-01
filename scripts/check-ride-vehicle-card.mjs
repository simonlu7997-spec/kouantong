import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const demo = JSON.parse(fs.readFileSync('/tmp/ride-demo.json', 'utf8'));
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const [name, value] = demo.cookie.split('=');
await context.addCookies([{ name, value: decodeURIComponent(value), domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/ride?rideId=' + demo.rideId, { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(3500);
const s = await page.evaluate(() => {
  const card = document.querySelector('[data-testid="ride-vehicle"]');
  return {
    statusCard: Boolean(document.querySelector('[data-testid="ride-status"]')),
    vehicleCard: Boolean(card),
    plate: document.querySelector('[data-testid="ride-vehicle-plate"]')?.textContent?.trim() ?? null,
    model: document.querySelector('[data-testid="ride-vehicle-model"]')?.textContent?.trim() ?? null,
    driver: document.querySelector('[data-testid="ride-vehicle-driver"]')?.textContent?.trim() ?? null,
    phoneRow: (() => { const r = document.querySelector('[data-testid="ride-phone-row"]'); if (!r) return null; const b = r.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; })(),
    labels: Array.from(document.querySelectorAll('.ride-row__label')).map((e) => e.textContent),
  };
});
fs.writeFileSync('/tmp/ride-vehicle-card.log', JSON.stringify(s, null, 1));
await page.screenshot({ path: '/tmp/ride-vehicle-card.png', fullPage: true });
await browser.close();
