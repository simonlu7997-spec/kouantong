import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
const failed = [];
page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 400) failed.push(r.status() + ' ' + r.url().slice(0, 80)); });
await page.goto('https://www.bianxiaoer.net/', { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(3000);
const out = await page.evaluate(() => {
  const carousel = document.querySelector('[data-testid="home-nearby"]');
  const dots = document.querySelectorAll('[data-testid="home-nearby-dots"] span, [data-testid="home-nearby-dots"] .dot');
  const ad = document.querySelector('[data-testid="home-ad"]');
  return {
    carousel: Boolean(carousel),
    carouselHeight: carousel ? Math.round(carousel.getBoundingClientRect().height) : 0,
    cards: document.querySelectorAll('[data-testid^="home-nearby-page-"] .nearby-card').length,
    pages: document.querySelectorAll('[data-testid^="home-nearby-page-"]').length,
    dots: dots.length,
    firstCard: document.querySelector('.nearby-card')?.textContent?.slice(0, 40) ?? null,
    ad: ad ? ad.textContent?.slice(0, 40) : null,
  };
});
await page.screenshot({ path: '/tmp/prod-home-final.png', fullPage: true });
fs.writeFileSync('/tmp/prod-home-final.log', JSON.stringify({ out, failed }, null, 1));
await browser.close();
