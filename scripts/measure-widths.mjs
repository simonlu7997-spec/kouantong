import { chromium } from '@playwright/test';
const BASE = 'http://127.0.0.1:3401';
const routes = ['/', '/chat', '/stay', '/shop', '/ride'];
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
const page = await context.newPage();
const out = [];
for (const path of routes) {
  await page.goto(BASE + path, { waitUntil: 'networkidle' }).catch(() => {});
  await page.waitForTimeout(900);
  const m = await page.evaluate(() => {
    const pick = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { w: Math.round(r.width), x: Math.round(r.x) }; };
    return {
      innerWidth: window.innerWidth,
      bodyW: document.body.getBoundingClientRect().width,
      app: pick('.bx-app'),
      screen: pick('.bx-screen'),
      content: pick('.content'),
      hero: pick('.hero'),
      pageHead: pick('.page-head'),
    };
  });
  out.push({ path, ...m });
}
console.log(JSON.stringify(out, null, 1));
await browser.close();
