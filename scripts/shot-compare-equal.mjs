import { chromium } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 2100, height: 560 }, deviceScaleFactor: 2 });
const page = await context.newPage();
await page.goto('file:///tmp/compare2.html');
await page.waitForTimeout(700);
await page.screenshot({ path: '/tmp/compare-equal.png', fullPage: true });
console.log('ok');
await browser.close();
