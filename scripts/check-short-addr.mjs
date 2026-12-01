import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const demo = JSON.parse(fs.readFileSync('/tmp/ride-demo.json', 'utf8'));
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();

// 1) 吃住 - 餐饮休闲卡片的地址
await page.goto('http://127.0.0.1:3401/stay?segment=food', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2500);
const food = await page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="food-restaurants"] .meta-9, [data-testid="food-leisure"] .meta-9')).map((e) => e.textContent).slice(0, 5));

// 2) 叫车单状态卡（带测试 cookie）
const [name, value] = demo.cookie.split('=');
await context.addCookies([{ name, value: decodeURIComponent(value), domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
await page.goto('http://127.0.0.1:3401/ride?rideId=' + demo.rideId, { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(3000);
const ride = await page.evaluate(() => ({
  head: document.querySelector('[data-testid="ride-status"] .card-head')?.textContent?.trim() ?? null,
  points: Array.from(document.querySelectorAll('[data-testid="ride-status"] .pt-row span')).map((e) => e.textContent?.trim()).slice(0, 2),
}));
fs.writeFileSync('/tmp/short-addr.log', JSON.stringify({ food, ride }, null, 1));
console.log(JSON.stringify({ food, ride }, null, 1));
await browser.close();
