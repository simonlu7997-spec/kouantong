import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const LOG = '/tmp/food-hide.log';
fs.writeFileSync(LOG, '');
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
const read = async () => page.evaluate(() => ({
  restaurants: document.querySelectorAll('[data-testid="food-restaurants"] li').length,
  leisure: document.querySelectorAll('[data-testid="food-leisure"] li').length,
  hasRestaurantHead: document.body.innerText.includes('餐饮 · 到店现付'),
  hasLeisureHead: document.body.innerText.includes('休闲娱乐 · 到店现付'),
  empty: Boolean(document.querySelector('[data-testid="food-empty"]')),
}));
await page.goto('http://127.0.0.1:3401/stay?segment=food', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2200);
fs.appendFileSync(LOG, 'initial ' + JSON.stringify(await read()) + '\n');
await page.getByTestId('food-search-input').fill('抓饭');
await page.getByTestId('food-search-btn').click();
await page.waitForTimeout(2200);
fs.appendFileSync(LOG, 'search抓饭 ' + JSON.stringify(await read()) + '\n');
await page.getByTestId('food-search-input').fill('zzzz不存在');
await page.getByTestId('food-search-btn').click();
await page.waitForTimeout(2200);
fs.appendFileSync(LOG, 'search无匹配 ' + JSON.stringify(await read()) + '\n');
await page.screenshot({ path: '/tmp/food-nomatch.png' });
await browser.close();
