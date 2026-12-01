import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';

// 复用刚才造通知时的那条访客 cookie，确保浏览器看到同一访客
// curl 的 cookie 文件把 HttpOnly 写成 "#HttpOnly_域名" 前缀，不能按 # 直接过滤掉
const jar = fs
  .readFileSync('/tmp/nv.txt', 'utf8')
  .split('\n')
  .map((line) => (line.startsWith('#HttpOnly_') ? line.slice('#HttpOnly_'.length) : line))
  .filter((line) => line && !line.startsWith('#'));
let cookieValue = null;
for (const line of jar) {
  const parts = line.split('\t');
  if (parts.length >= 7 && parts[5] === 'kt_vid') cookieValue = parts[6].trim();
}
if (!cookieValue) throw new Error('kt_vid not found');

const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
await context.addCookies([{ name: 'kt_vid', value: cookieValue, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
const page = await context.newPage();
const out = {};

await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(2500);
out.badgeBefore = await page.evaluate(() => document.querySelector('.bx-badge')?.textContent?.trim() ?? null);

await page.locator('[data-testid="home-notifications"]').click();
await page.waitForTimeout(1200);
out.sheet = await page.evaluate(() => {
  const items = Array.from(document.querySelectorAll('.notif-item'));
  return {
    count: items.length,
    titles: items.map((el) => (el.querySelector('.notif-item__title')?.textContent ?? '').slice(0, 22)),
    times: items.map((el) => el.querySelector('.notif-item__time')?.textContent?.trim()),
    isoLeak: items.some((el) => /T\d{2}:|GMT|Z$/.test(el.querySelector('.notif-item__time')?.textContent ?? '')),
  };
});
out.badgeAfterOpen = await page.evaluate(() => document.querySelector('.bx-badge')?.textContent?.trim() ?? null);

// 关闭并刷新：服务端水位线已推进，角标应保持消失
await page.locator('.bx-sheet__close').click();
await page.waitForTimeout(500);
await page.reload({ waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2500);
out.badgeAfterReload = await page.evaluate(() => document.querySelector('.bx-badge')?.textContent?.trim() ?? null);
out.listAfterReload = await page.evaluate(async () => {
  const res = await fetch('/api/v1/home?locale=zh-CN', { credentials: 'include' });
  const body = await res.json();
  return { unread: body.data.notifications.unreadCount, count: body.data.notifications.items.length };
});

fs.writeFileSync('/tmp/notif-e2e-ui.json', JSON.stringify(out, null, 1));
await browser.close();
