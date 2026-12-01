import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
const out = {};
await page.goto('https://kouantong.pect-dapp.io/', { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(3500);
out.home = await page.evaluate(() => ({
  title: document.title,
  hasProfile: Boolean(document.querySelector('[data-testid="home-profile"]')),
  hasBell: Boolean(document.querySelector('[data-testid="home-notifications"]')),
  actions: Array.from(document.querySelectorAll('.actions > *')).map((el) => el.className),
}));
await page.locator('[data-testid="home-profile"]').click();
await page.waitForTimeout(3000);
out.me = await page.evaluate(() => ({
  path: location.pathname,
  title: document.querySelector('.page-title')?.textContent?.trim() ?? null,
  profileCard: Boolean(document.querySelector('[data-testid="me-profile-card"]')),
  filters: Array.from(document.querySelectorAll('[data-testid="me-order-filters"] .mo-item')).map((b) => b.textContent?.replace(/\d/g, '').trim()),
  services: document.querySelectorAll('[data-testid="me-services"] .ms-item').length,
  settings: document.querySelectorAll('[data-testid="me-settings"] .ms-row').length,
  error: document.querySelector('[data-testid="me-error"]')?.textContent?.trim() ?? null,
}));
await page.screenshot({ path: '/tmp/prod-me.png', fullPage: true });
fs.writeFileSync('/tmp/prod-check.log', JSON.stringify(out, null, 1));
await browser.close();
