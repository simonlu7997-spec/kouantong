import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2500);
const s = await page.evaluate(() => {
  const pages = Array.from(document.querySelectorAll('[data-testid^="home-nearby-page-"]'));
  return {
    pages: pages.length,
    perPage: pages.map((p) => p.querySelectorAll('button').length),
    dots: document.querySelectorAll('[data-testid="home-nearby-dots"] .dot').length,
    names: pages.map((p) => Array.from(p.querySelectorAll('.strong-12')).map((e) => e.textContent)),
  };
});
fs.writeFileSync('/tmp/nearby-carousel.log', JSON.stringify(s, null, 1));
await page.screenshot({ path: '/tmp/home-nearby.png', fullPage: true });
await browser.close();
