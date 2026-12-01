import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2500);
const before = await page.evaluate(() => {
  const cards = Array.from(document.querySelectorAll('.nearby-card'));
  const c = document.querySelector('[data-testid="home-nearby"]');
  return {
    cardW: cards.slice(0, 2).map((el) => Math.round(el.getBoundingClientRect().width)),
    cardH: cards.slice(0, 2).map((el) => Math.round(el.getBoundingClientRect().height)),
    containerW: c ? Math.round(c.clientWidth) : null,
    scrollW: c ? Math.round(c.scrollWidth) : null,
    counter: document.querySelector('[data-testid="home-nearby-counter"]')?.textContent?.trim() ?? null,
    dotTags: Array.from(document.querySelectorAll('[data-testid="home-nearby-dots"] .dot')).map((d) => d.tagName),
  };
});
await page.getByTestId('home-nearby-dot-2').click();
await page.waitForTimeout(900);
const after = await page.evaluate(() => {
  const c = document.querySelector('[data-testid="home-nearby"]');
  return {
    scrollLeft: c ? Math.round(c.scrollLeft) : null,
    counter: document.querySelector('[data-testid="home-nearby-counter"]')?.textContent?.trim() ?? null,
  };
});
fs.writeFileSync('/tmp/nearby3.log', JSON.stringify({ before, after }, null, 1));
await page.screenshot({ path: '/tmp/home-nearby3.png', fullPage: true });
await browser.close();
