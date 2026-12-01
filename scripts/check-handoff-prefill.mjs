import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const out = {};
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/chat', { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(2000);
await page.fill('[data-testid="chat-input"]', '我要从霍尔果斯口岸去火车站，两个人');
await page.locator('[data-testid="chat-send"]').click().catch(async () => { await page.keyboard.press('Enter'); });
await page.waitForTimeout(6000);
out.cardShown = await page.locator('[data-testid="need-handoff"]').count();
if (out.cardShown > 0) {
  await page.locator('[data-testid="need-handoff-open"]').click();
  await page.waitForTimeout(2500);
  out.afterOpen = {
    path: new URL(page.url()).pathname,
    query: new URL(page.url()).search,
    origin: await page.locator('[data-testid="ride-origin-input"]').inputValue().catch(() => null),
    destination: await page.locator('[data-testid="ride-destination-input"]').inputValue().catch(() => null),
  };
}
fs.writeFileSync('/tmp/handoff-verify.json', JSON.stringify(out, null, 1));
await page.screenshot({ path: '/tmp/handoff-verify.png' });
await browser.close();
