import { chromium, devices } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1500);
const info = await page.evaluate(() => {
  const input = document.querySelector('[data-testid="home-ask-input"]');
  const voice = document.querySelector('[data-testid="home-ask-voice"]');
  const r = (el) => { const b = el?.getBoundingClientRect(); return b ? { w: Math.round(b.width), h: Math.round(b.height) } : null; };
  return { input: r(input), voice: r(voice), placeholder: input?.getAttribute('placeholder') ?? null, voiceLabel: voice?.getAttribute('aria-label') ?? null };
});
console.log(JSON.stringify(info));
await page.screenshot({ path: '/tmp/home-askbar.png' });
await browser.close();
