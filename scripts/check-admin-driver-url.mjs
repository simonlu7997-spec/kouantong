import { chromium } from '@playwright/test';
import fs from 'node:fs';
const out = {};
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
try {
  await page.goto('https://admin.pect-dapp.io/driver/login', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3000);
  out.url = page.url();
  out.title = await page.title();
  out.hasAccount = await page.locator('[data-testid="driver-account"]').count();
  out.hasSubmit = await page.locator('[data-testid="driver-login-submit"]').count();
  out.heading = (await page.evaluate(() => document.body.innerText.slice(0, 80))).replace(/\s+/g, ' ');
} catch (error) {
  out.error = String(error).slice(0, 200);
}
fs.writeFileSync('/tmp/admin-driver-url.json', JSON.stringify(out, null, 1));
await browser.close();
