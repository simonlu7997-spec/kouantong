import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1800);
const read = () => page.evaluate(() => ({
  dots: document.querySelectorAll('[data-testid="home-nearby-dots"] .dot').length,
  hasCounter: Boolean(document.querySelector('[data-testid="home-nearby-counter"]')),
  hasToggle: Boolean(document.querySelector('[data-testid="home-nearby-autoplay"]')),
  scrollLeft: Math.round(document.querySelector('[data-testid="home-nearby"]')?.scrollLeft ?? 0),
  activeDot: Array.from(document.querySelectorAll('[data-testid="home-nearby-dots"] .dot')).findIndex((d) => d.classList.contains('is-active')),
}));
const t0 = await read();
await page.waitForTimeout(4800);
const t1 = await read();
fs.writeFileSync('/tmp/dots.log', JSON.stringify({ t0, t1 }, null, 1));
await page.screenshot({ path: '/tmp/home-dots.png' });
await browser.close();
