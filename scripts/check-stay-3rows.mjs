import { chromium, devices } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/stay', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1200);
const layout = await page.evaluate(() => {
  const f = document.querySelector('[data-testid="stay-form"]');
  const kids = f ? Array.from(f.children).map((el) => Math.round(el.getBoundingClientRect().top)) : [];
  const cin = document.querySelector('[data-testid="hotel-checkin"]')?.getBoundingClientRect();
  const cout = document.querySelector('[data-testid="hotel-checkout"]')?.getBoundingClientRect();
  return {
    rows: [...new Set(kids)].length,
    sameRowDates: cin && cout ? Math.abs(cin.top - cout.top) < 2 : null,
    hasSelect: Boolean(document.querySelector('[data-testid="hotel-room-type"]')),
    hasPriceInput: Boolean(document.querySelector('[data-testid="hotel-price-max"]')),
  };
});
await page.selectOption('[data-testid="hotel-room-type"]', 'AUTO-TRIPLE');
await page.getByTestId('hotel-price-max').fill('400');
await page.getByTestId('hotel-search').click();
await page.waitForTimeout(2500);
const results = await page.evaluate(() => {
  const names = Array.from(document.querySelectorAll('[data-testid="hotel-results"] .meta-9')).map((el) => el.textContent);
  return { count: names.length, unique: [...new Set(names)] };
});
await page.screenshot({ path: '/tmp/stay-3rows.png', fullPage: false });
console.log(JSON.stringify({ layout, results }, null, 1));
await browser.close();
