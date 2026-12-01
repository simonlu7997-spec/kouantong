import { chromium } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 2080, height: 620 }, deviceScaleFactor: 2 });
const page = await context.newPage();
await page.goto('file:///tmp/compare.html');
await page.waitForTimeout(800);
await page.screenshot({ path: '/tmp/compare-round2.png', fullPage: true });
console.log('ok');
await browser.close();
