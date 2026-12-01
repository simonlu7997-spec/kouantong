import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/stay?segment=food', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2500);
const s = await page.evaluate(() => ({
  search: Boolean(document.querySelector('[data-testid="food-search-box"]')),
  restaurants: document.querySelectorAll('[data-testid="food-restaurants"] li').length,
  leisure: document.querySelectorAll('[data-testid="food-leisure"] li').length,
  ad: Boolean(document.querySelector('[data-testid="food-ad"]')),
  adText: document.querySelector('[data-testid="food-ad"]')?.textContent?.slice(0, 60) ?? null,
}));
// 搜索测试
await page.getByTestId('food-search-input').fill('酒店');
await page.getByTestId('food-search-btn').click();
await page.waitForTimeout(2000);
const afterSearch = await page.evaluate(() => ({
  restaurants: document.querySelectorAll('[data-testid="food-restaurants"] li').length,
  leisure: document.querySelectorAll('[data-testid="food-leisure"] li').length,
  empty: Array.from(document.querySelectorAll('.bx-empty__text')).map((el) => el.textContent),
}));
fs.writeFileSync('/tmp/foodcheck.log', JSON.stringify({ s, afterSearch }, null, 1));
await page.screenshot({ path: '/tmp/food-page.png', fullPage: true });
await browser.close();
