import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
const out = {};
for (const [name, path] of [['stay', '/stay'], ['shop', '/shop'], ['ride', '/ride']]) {
  await page.goto('http://127.0.0.1:3401' + path, { waitUntil: 'networkidle' }).catch(() => {});
  await page.waitForTimeout(1500);
  const before = await page.evaluate(() => {
    const head = document.querySelector('.page-head');
    const sw = head?.querySelector('[data-testid="locale-switcher"]');
    return {
      hasSwitcher: Boolean(sw),
      items: sw ? Array.from(sw.querySelectorAll('button')).map((b) => b.textContent) : [],
      title: document.querySelector('.page-title')?.textContent?.trim() ?? null,
    };
  });
  // 切俄语
  const ruBtn = page.locator('.page-head [data-testid="locale-switcher"] button[data-locale="ru-RU"]');
  let after = null;
  if (await ruBtn.count()) {
    await ruBtn.first().click();
    await page.waitForTimeout(900);
    after = await page.evaluate(() => document.querySelector('.page-title')?.textContent?.trim() ?? null);
  }
  out[name] = { before, afterTitle: after };
}
fs.writeFileSync('/tmp/locale-switcher.log', JSON.stringify(out, null, 1));
await page.screenshot({ path: '/tmp/locale-switcher.png', fullPage: true });
await browser.close();
