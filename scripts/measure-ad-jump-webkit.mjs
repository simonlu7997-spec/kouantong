import { webkit, devices } from '@playwright/test';
import fs from 'node:fs';
let browser;
try {
  browser = await webkit.launch();
} catch (error) {
  fs.writeFileSync('/tmp/webkit-error.txt', String(error));
  process.exit(0);
}
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('https://www.bianxiaoer.net/', { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
await page.waitForTimeout(1500);
const rows = [];
for (let i = 0; i < 50; i += 1) {
  rows.push(await page.evaluate(() => {
    const r = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return Math.round(b.top) + '/' + Math.round(b.height * 100) / 100;
    };
    return {
      t: Math.round(performance.now()),
      y: Math.round(window.scrollY),
      ad01: r('[data-testid="ad-01"]'),
      ad02: r('[data-testid="ad-02"]'),
      nearby: r('[data-testid="home-nearby"]'),
      dots: r('[data-testid="home-nearby-dots"]'),
      active: document.querySelector('[data-testid="home-nearby-dots"] .dot.is-active')?.getAttribute('aria-label') ?? null,
      bodyH: document.body.scrollHeight,
    };
  }));
  await page.waitForTimeout(280);
}
fs.writeFileSync('/tmp/ad-jump-webkit.json', JSON.stringify(rows, null, 1));
await browser.close();
