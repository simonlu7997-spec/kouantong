import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
const out = {};
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(2500);
await page.locator('[data-testid="home-notifications"]').click();
await page.waitForTimeout(800);
out.sheet = await page.evaluate(() => {
  const sheet = document.querySelector('[data-testid="notifications-sheet"]');
  const _body = sheet?.querySelector('.bx-sheet__body');
  const items = sheet?.querySelectorAll('.notif-item') ?? [];
  return {
    open: Boolean(sheet),
    grabber: Boolean(sheet?.querySelector('.bx-sheet__grabber')),
    title: sheet?.querySelector('.bx-sheet__title')?.textContent?.trim() ?? null,
    items: items.length,
    firstTime: items[0]?.querySelector('.notif-item__time')?.textContent?.trim() ?? null,
    firstTitle: items[0]?.querySelector('.notif-item__title')?.textContent?.trim() ?? null,
    empty: Boolean(sheet?.querySelector('[data-testid="notifications-empty"]')),
    bodyOverflow: getComputedStyle(document.body).overflow,
    sheetMaxHeight: sheet ? Math.round(sheet.querySelector('.bx-sheet').getBoundingClientRect().height) : null,
    viewportH: window.innerHeight,
    isoLeak: Array.from(sheet?.querySelectorAll('.notif-item__time') ?? []).some((el) => /T\d{2}:\d{2}|GMT|Z$/.test(el.textContent ?? '')),
  };
});
// 关闭后背景滚动应恢复
await page.locator('.bx-sheet__close').click();
await page.waitForTimeout(400);
out.afterClose = await page.evaluate(() => ({ bodyOverflow: getComputedStyle(document.body).overflow, sheetGone: !document.querySelector('[data-testid="notifications-sheet"]') }));
// 再打开点击第一条，验证会关闭并跳转（若有数据）
await page.locator('[data-testid="home-notifications"]').click();
await page.waitForTimeout(600);
const first = page.locator('.notif-item').first();
if (await first.count()) {
  await first.click();
  await page.waitForTimeout(800);
  out.afterItemClick = { path: new URL(page.url()).pathname, sheetGone: await page.locator('[data-testid="notifications-sheet"]').count() === 0 };
}
await page.screenshot({ path: '/tmp/notif-sheet.png', fullPage: false });
fs.writeFileSync('/tmp/notif-check.json', JSON.stringify(out, null, 1));
await browser.close();
