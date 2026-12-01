import { chromium, devices } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/stay', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1200);
const has = await page.evaluate(() => ({
  roomFilter: Boolean(document.querySelector('[data-testid="hotel-room-type-filter"]')),
  priceFilter: Boolean(document.querySelector('[data-testid="hotel-price-filter"]')),
  chips: Array.from(document.querySelectorAll('[data-testid="hotel-room-type-filter"] .fchip')).map((el) => el.textContent),
}));
// 选三床房并查询
await page.getByTestId('hotel-room-AUTO-TRIPLE').click();
await page.getByTestId('hotel-price-40000').click();
await page.getByTestId('hotel-search').click();
await page.waitForTimeout(2500);
const results = await page.evaluate(() => {
  const items = Array.from(document.querySelectorAll('[data-testid="hotel-results"] .meta-9')).map((el) => el.textContent);
  return { count: items.length, sample: items.slice(0, 3) };
});
await page.screenshot({ path: '/tmp/stay-filters.png', fullPage: false });
console.log(JSON.stringify({ has, results }, null, 1));
await browser.close();
