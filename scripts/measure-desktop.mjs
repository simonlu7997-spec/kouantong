import { chromium } from '@playwright/test';

const BASE = 'http://127.0.0.1:3401';
const screens = ['/', '/chat', '/stay', '/shop', '/ride'];

const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'zh-CN' });
const page = await context.newPage();
const rows = [];
for (const path of screens) {
  await page.goto(BASE + path, { waitUntil: 'networkidle' }).catch(() => {});
  await page.waitForTimeout(1000);
  const m = await page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [Math.round(r.width), Math.round(r.height), Math.round(r.x), Math.round(r.y)];
    };
    const app = document.querySelector('.bx-app');
    return {
      vw: window.innerWidth,
      scrollW: document.documentElement.scrollWidth,
      app: box('.bx-app'),
      screen: box('.bx-screen'),
      content: box('.content'),
      appStyleWidth: app ? getComputedStyle(app).width : null,
      appMaxWidth: app ? getComputedStyle(app).maxWidth : null,
      bodyScrollH: document.body.scrollHeight,
      bodyClientH: document.body.clientHeight,
    };
  });
  rows.push({ path, ...m });
}
console.log(JSON.stringify(rows, null, 1));
await browser.close();
