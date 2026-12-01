import { chromium } from '@playwright/test';
import fs from 'node:fs';
const urls = [
  'https://kouantong.pect-dapp.io/admin/driver/login',
  'https://kouantong.pect-dapp.io/driver/login',
  'https://admin.pect-dapp.io/driver/login',
  'https://www.bianxiaoer.net/admin/driver/login',
];
const browser = await chromium.launch({ channel: 'chrome' });
const results = [];
for (const url of urls) {
  const page = await browser.newPage();
  let status = null;
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    status = resp?.status() ?? null;
    await page.waitForTimeout(2500);
    const info = await page.evaluate(() => ({
      title: document.title,
      hasDriverForm: Boolean(document.querySelector('[data-testid="driver-account"]')),
      hasStaffForm: Boolean(document.querySelector('input[type="password"]')) && !document.querySelector('[data-testid="driver-account"]'),
      path: location.pathname,
      text: document.body.innerText.slice(0, 60).replace(/\s+/g, ' '),
    }));
    results.push({ url, status, ...info });
  } catch (error) {
    results.push({ url, status, error: String(error).slice(0, 120) });
  }
  await page.close();
}
fs.writeFileSync('/tmp/driver-urls.json', JSON.stringify(results, null, 1));
await browser.close();
