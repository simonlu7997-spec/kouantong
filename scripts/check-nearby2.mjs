import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2500);
const before = await page.evaluate(() => {
  const c = document.querySelector('[data-testid="home-nearby"]');
  const pages = Array.from(document.querySelectorAll('[data-testid^="home-nearby-page-"]'));
  const cards = Array.from(document.querySelectorAll('.nearby-card'));
  return {
    containerW: c ? Math.round(c.clientWidth) : null,
    scrollW: c ? Math.round(c.scrollWidth) : null,
    pageW: pages.map((p) => Math.round(p.getBoundingClientRect().width)),
    cardW: cards.slice(0, 2).map((p) => Math.round(p.getBoundingClientRect().width)),
    cardH: cards.slice(0, 2).map((p) => Math.round(p.getBoundingClientRect().height)),
    dots: document.querySelectorAll('[data-testid="home-nearby-dots"] .dot').length,
  };
});
// 滑到第二页
const after = await page.evaluate(async () => {
  const c = document.querySelector('[data-testid="home-nearby"]');
  if (!c) return null;
  c.scrollTo({ left: c.clientWidth, behavior: 'instant' });
  await new Promise((r) => setTimeout(r, 400));
  const activeDot = Array.from(document.querySelectorAll('[data-testid="home-nearby-dots"] .dot')).findIndex((d) => d.classList.contains('is-active'));
  return { scrollLeft: Math.round(c.scrollLeft), activeDot };
});
fs.writeFileSync('/tmp/nearby2.log', JSON.stringify({ before, after }, null, 1));
await page.screenshot({ path: '/tmp/home-nearby2.png', fullPage: true });
await browser.close();
