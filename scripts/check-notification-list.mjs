import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
const now = new Date();
const iso = (mins) => new Date(now.getTime() - mins * 60000).toISOString();
await page.route('**/api/v1/home**', async (route) => {
  const response = await route.fetch();
  const body = await response.json();
  body.data.notifications = {
    unreadCount: 2,
    items: [
      { id: 'n1', type: 'hotel', title: '金桥宾馆 · 大床房 已确认，今晚 1 间', occurredAt: iso(5), target: { screen: 'stay', query: { orderId: 'abc' } } },
      { id: 'n2', type: 'ride', title: '司机 阿斯哈尔 已接单，正在赶来（新F123456）', occurredAt: iso(180), target: { screen: 'ride' } },
      { id: 'n3', type: 'shopping', title: '代搜订单 已到口岸自提点，请携带取货码领取', occurredAt: new Date(now.getTime() - 26 * 3600000).toISOString() },
    ],
  };
  await route.fulfill({ response, json: body });
});
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(2000);
await page.locator('[data-testid="home-notifications"]').click();
await page.waitForTimeout(800);
const out = await page.evaluate(() => {
  const items = Array.from(document.querySelectorAll('.notif-item'));
  return {
    count: items.length,
    times: items.map((el) => el.querySelector('.notif-item__time')?.textContent?.trim()),
    titles: items.map((el) => (el.querySelector('.notif-item__title')?.textContent ?? '').slice(0, 18)),
    icons: items.map((el) => Boolean(el.querySelector('.notif-item__icon svg'))),
    isoLeak: items.some((el) => /T\d{2}:|GMT|Z$/.test(el.querySelector('.notif-item__time')?.textContent ?? '')),
    minHeight: items[0] ? Math.round(items[0].getBoundingClientRect().height) : 0,
  };
});
await page.locator('.notif-item').first().click();
await page.waitForTimeout(800);
out.afterTap = { path: new URL(page.url()).pathname + new URL(page.url()).search, sheetClosed: (await page.locator('[data-testid="notifications-sheet"]').count()) === 0 };
fs.writeFileSync('/tmp/notif-list-check.json', JSON.stringify(out, null, 1));
await browser.close();
