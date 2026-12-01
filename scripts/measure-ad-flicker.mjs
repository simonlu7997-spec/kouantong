import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const url = process.argv[2] || 'http://127.0.0.1:3401/';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(2000);
const rows = [];
for (let i = 0; i < 52; i += 1) {
  rows.push(await page.evaluate(() => {
    const vis = (sel) => document.querySelector(sel)?.getAttribute('data-ad-visible') ?? null;
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return Math.round(b.top * 10) / 10 + '/' + Math.round(b.height * 10) / 10;
    };
    return {
      ad01: vis('[data-testid="ad-01"]'),
      ad02: vis('[data-testid="ad-02"]'),
      ad01Box: box('[data-testid="ad-01"]'),
      ad02Box: box('[data-testid="ad-02"]'),
      active: document.querySelector('[data-testid="home-nearby-dots"] .dot.is-active')?.getAttribute('aria-label') ?? null,
    };
  }));
  await page.waitForTimeout(250);
}
fs.writeFileSync('/tmp/ad-flicker-' + (url.includes('127.0.0.1') ? 'local' : 'prod') + '.json', JSON.stringify(rows, null, 1));
await browser.close();
