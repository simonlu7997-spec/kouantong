import { chromium, devices } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1500);
const before = await page.evaluate(() => {
  const c = document.querySelector('.content');
  const n = document.querySelector('[data-testid="home-nearby"]');
  return {
    vh: window.innerHeight,
    appH: document.querySelector('.bx-app')?.getBoundingClientRect().height,
    contentClientH: c?.clientHeight,
    contentScrollH: c?.scrollHeight,
    canScroll: c ? c.scrollHeight > c.clientHeight + 2 : null,
    nearbyExists: Boolean(n),
    nearbyTop: n ? Math.round(n.getBoundingClientRect().top) : null,
    bodyScrollH: document.body.scrollHeight,
    text: (document.querySelector('.content')?.textContent || '').slice(-120),
  };
});
// 尝试滚到底
const after = await page.evaluate(() => {
  const c = document.querySelector('.content');
  if (c) c.scrollTop = c.scrollHeight;
  window.scrollTo(0, document.body.scrollHeight);
  const n = document.querySelector('[data-testid="home-nearby"]');
  return { scrollTop: c ? Math.round(c.scrollTop) : null, nearbyTop: n ? Math.round(n.getBoundingClientRect().top) : null };
});
console.log(JSON.stringify({ before, after }, null, 1));
await browser.close();
