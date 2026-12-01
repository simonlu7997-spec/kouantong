import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const out = { pages: [] };
const browser = await chromium.launch({ channel: 'chrome' });
for (const [name, url] of [
  ['admin-root', 'https://www.bianxiaoer.net/admin/'],
  ['driver-login', 'https://www.bianxiaoer.net/admin/driver/login'],
  ['staff-login', 'https://www.bianxiaoer.net/admin/login'],
]) {
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
  const page = await context.newPage();
  const failed = [];
  page.on('response', (r) => { if (r.status() >= 400) failed.push(r.status() + ' ' + r.url().slice(-40)); });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3000);
    out.pages.push({
      name,
      title: await page.title(),
      path: new URL(page.url()).pathname,
      textLen: (await page.evaluate(() => document.body.innerText.trim().length)),
      snippet: (await page.evaluate(() => document.body.innerText.trim().slice(0, 40))).replace(/\s+/g, ' '),
      hasDriverForm: await page.locator('[data-testid="driver-account"]').count(),
      failed: failed.slice(0, 3),
    });
  } catch (error) {
    out.pages.push({ name, error: String(error).slice(0, 150) });
  }
  await context.close();
}
fs.writeFileSync('/tmp/admin-live-check.json', JSON.stringify(out, null, 1));
await browser.close();
