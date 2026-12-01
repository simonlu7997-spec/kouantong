import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2000);
const read = () => page.evaluate(() => ({
  counter: document.querySelector('[data-testid="home-nearby-counter"]')?.textContent?.trim() ?? null,
  scrollLeft: Math.round(document.querySelector('[data-testid="home-nearby"]')?.scrollLeft ?? 0),
  paused: document.querySelector('[data-testid="home-nearby-autoplay"]')?.getAttribute('aria-pressed'),
}));
const t0 = await read();
await page.waitForTimeout(4800);
const t1 = await read();
await page.waitForTimeout(4800);
const t2 = await read();
// 暂停
await page.getByTestId('home-nearby-autoplay').click();
const paused0 = await read();
await page.waitForTimeout(4800);
const paused1 = await read();
fs.writeFileSync('/tmp/autoplay.log', JSON.stringify({ t0, t1, t2, paused0, paused1 }, null, 1));
await page.screenshot({ path: '/tmp/home-autoplay.png' });
await browser.close();
