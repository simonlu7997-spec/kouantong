import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('https://www.bianxiaoer.net/', { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(1500);
// 滚到广告卡/轮播区域，模拟用户真实停留位置
await page.evaluate(() => {
  const el = document.querySelector('[data-testid="home-nearby"]');
  el?.scrollIntoView({ block: 'center' });
});
await page.waitForTimeout(800);
const rows = [];
for (let i = 0; i < 60; i += 1) {
  rows.push(await page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return Math.round(b.top * 10) / 10 + '/' + Math.round(b.height * 10) / 10;
    };
    return {
      t: Math.round(performance.now()),
      y: Math.round(window.scrollY * 10) / 10,
      ad01: box('[data-testid="ad-01"]'),
      ad02: box('[data-testid="ad-02"]'),
      nearby: box('[data-testid="home-nearby"]'),
      visible: document.querySelector('[data-testid="ad-01"]')?.getAttribute('data-ad-visible'),
      active: document.querySelector('[data-testid="home-nearby-dots"] .dot.is-active')?.getAttribute('aria-label') ?? null,
      bodyH: document.body.scrollHeight,
    };
  }));
  await page.waitForTimeout(250);
}
fs.writeFileSync('/tmp/ad-jump3.json', JSON.stringify(rows, null, 1));
await browser.close();
