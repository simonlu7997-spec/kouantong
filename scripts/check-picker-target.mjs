import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN', geolocation: { latitude: 44.2186, longitude: 80.4152 }, permissions: ['geolocation'] });
const page = await context.newPage();
const out = { steps: [] };
await page.goto('http://127.0.0.1:3401/ride', { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(2000);

const readState = () => page.evaluate(() => {
  const active = (sel) => document.querySelector(sel)?.className.includes('is-active') ?? null;
  return {
    pickerOpen: Boolean(document.querySelector('[data-testid="ride-map-picker"]')),
    originActive: active('[data-testid="ride-map-target-origin"]'),
    destinationActive: active('[data-testid="ride-map-target-destination"]'),
  };
});

// 1) 先点「目的地」行的选点
await page.locator('[data-testid="ride-pick-destination"]').first().click();
await page.waitForTimeout(2500);
out.steps.push({ case: 'click destination row', ...(await readState()) });

// 2) 关闭后点「上车点」行，确认仍回到 origin
await page.locator('[data-testid="ride-pick-destination"]').first().click().catch(() => {});
await page.waitForTimeout(500);
await page.locator('[data-testid="ride-pick-origin"]').first().click();
await page.waitForTimeout(2000);
out.steps.push({ case: 'click origin row', ...(await readState()) });

fs.writeFileSync('/tmp/picker-target-check.json', JSON.stringify(out, null, 1));
await browser.close();
