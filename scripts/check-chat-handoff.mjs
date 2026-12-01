import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const out = {};
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/chat', { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(2000);
await page.fill('[data-testid="chat-input"]', '帮我找雪地靴 36 码');
await page.locator('[data-testid="chat-send"]').click().catch(async () => { await page.keyboard.press('Enter'); });
await page.waitForTimeout(6000);
out.choices = await page.locator('[data-testid="choice-item"]').count();
out.handoffCard = await page.locator('[data-testid="shopping-handoff"]').count();
if (out.choices > 0) {
  await page.locator('[data-testid="choice-item"]').first().click();
  await page.waitForTimeout(2500);
  out.afterTap = {
    path: new URL(page.url()).pathname,
    query: new URL(page.url()).searchParams.get('query'),
    prefilled: await page.locator('[data-testid="shopping-input"]').inputValue().catch(() => null),
  };
}
fs.writeFileSync('/tmp/chat-handoff.json', JSON.stringify(out, null, 1));
await browser.close();
