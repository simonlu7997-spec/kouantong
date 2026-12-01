import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/ride', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(3500);
const s = await page.evaluate(() => {
  const box = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), Math.round(r.top)]; };
  const chips = Array.from(document.querySelectorAll('.ride-row .qchip')).map((el) => el.textContent);
  return {
    mapCanvas: box('[data-testid="ride-fleet-map-canvas"]'),
    mapSection: box('[data-testid="ride-fleet-map"]'),
    vehicles: document.querySelector('[data-testid="ride-fleet-map-count"]')?.textContent?.trim() ?? null,
    originRow: box('[data-testid="ride-origin-row"]'),
    destRow: box('[data-testid="ride-destination-row"]'),
    chips,
    labels: Array.from(document.querySelectorAll('.ride-row__label')).map((el) => el.textContent),
    formHeight: Math.round(document.querySelector('.card.ride-card')?.getBoundingClientRect().height ?? 0),
  };
});
fs.writeFileSync('/tmp/ride2.log', JSON.stringify(s, null, 1));
await page.screenshot({ path: '/tmp/ride-page2.png', fullPage: true });
await browser.close();
