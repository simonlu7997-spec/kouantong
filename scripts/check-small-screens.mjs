import { chromium, devices } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chrome' });
const results = [];
for (const dev of ['iPhone SE', 'iPhone 13']) {
  const context = await browser.newContext({ ...devices[dev], locale: 'zh-CN' });
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle' }).catch(() => {});
  await page.waitForTimeout(1500);
  const before = await page.evaluate(() => {
    const c = document.querySelector('.content');
    return { vh: window.innerHeight, clientH: c?.clientHeight, scrollH: c?.scrollHeight };
  });
  await page.evaluate(() => { const c = document.querySelector('.content'); if (c) c.scrollTop = c.scrollHeight; });
  await page.waitForTimeout(400);
  const after = await page.evaluate(() => {
    const c = document.querySelector('.content');
    const near = document.querySelector('[data-testid="home-nearby"]');
    const tab = document.querySelector('.tabbar');
    const r = (el) => { const b = el?.getBoundingClientRect(); return b ? { top: Math.round(b.top), bottom: Math.round(b.bottom) } : null; };
    return { scrollTop: c ? Math.round(c.scrollTop) : null, nearby: r(near), tabbar: r(tab), overlap: near && tab ? Math.round(near.getBoundingClientRect().bottom - tab.getBoundingClientRect().top) : null };
  });
  results.push({ device: dev, before, after });
  await page.screenshot({ path: '/tmp/home-' + dev.replace(' ', '') + '.png' });
  await context.close();
}
console.log(JSON.stringify(results, null, 1));
await browser.close();
