import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/chat', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2500);
const before = await page.evaluate(() => {
  const chips = Array.from(document.querySelectorAll('[data-testid="shortcuts"] .qchip')).map((e) => e.textContent?.trim());
  return {
    adTop: Boolean(document.querySelector('[data-testid="chat-ad"]')),
    adText: document.querySelector('[data-testid="chat-ad"]')?.textContent?.slice(0, 40) ?? null,
    chips,
    hasOrdersChip: chips.includes('我的订单'),
    hasRideSubmitCard: Boolean(document.querySelector('.ad-inline')),
  };
});
// 点打车 chip
const rideChip = page.locator('[data-testid="shortcuts"] .qchip', { hasText: '打车' }).first();
await rideChip.click();
await page.waitForTimeout(1500);
const after = await page.evaluate(() => ({ url: location.pathname }));
fs.writeFileSync('/tmp/chat-changes.log', JSON.stringify({ before, after }, null, 1));
await page.screenshot({ path: '/tmp/chat-changes.png', fullPage: true });
await browser.close();
