import { chromium, devices } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1200);
await page.getByTestId('home-ask-input').fill('附近有什么好吃的');
await page.getByTestId('home-ask-input').press('Enter');
await page.waitForTimeout(2500);
const out = await page.evaluate(() => ({
  url: location.pathname,
  userBubble: document.body.innerText.includes('附近有什么好吃的'),
}));
console.log(JSON.stringify(out));
await page.screenshot({ path: '/tmp/chat-from-home.png' });
await browser.close();
