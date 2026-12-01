import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
const out = {};
await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2000);
out.home = await page.evaluate(() => {
  const profile = document.querySelector('[data-testid="home-profile"]');
  const bell = document.querySelector('[data-testid="home-notifications"]');
  const actions = document.querySelector('.actions');
  const order = actions ? Array.from(actions.children).map((el) => el.className) : [];
  return {
    hasProfileBtn: Boolean(profile),
    profileAria: profile?.getAttribute('aria-label') ?? null,
    hasBell: Boolean(bell),
    bellClass: bell?.className ?? null,
    actionOrder: order,
  };
});
await page.locator('[data-testid="home-profile"]').click();
await page.waitForTimeout(2200);
out.me = await page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  return {
    path: location.pathname,
    title: q('.page-title')?.textContent?.trim() ?? null,
    subtitle: q('.page-sub')?.textContent?.trim() ?? null,
    profileCard: Boolean(q('[data-testid="me-profile-card"]')),
    displayName: q('[data-testid="me-profile-card"] .strong-13')?.textContent?.trim() ?? null,
    tier: q('[data-testid="me-profile-card"] .chip-cream')?.textContent?.trim() ?? null,
    filters: Array.from(document.querySelectorAll('[data-testid="me-order-filters"] .mo-item')).map((b) => b.textContent?.replace(/\d/g, '').trim()),
    orderEmpty: q('[data-testid="me-order-list"] .me-empty')?.textContent?.trim() ?? null,
    services: Array.from(document.querySelectorAll('[data-testid="me-services"] .ms-lab')).map((b) => b.textContent?.trim()),
    settings: Array.from(document.querySelectorAll('[data-testid="me-settings"] .msr-lab')).map((b) => b.textContent?.trim()),
    hasLogout: Boolean(q('[data-testid="me-logout"]')),
    errors: q('[data-testid="me-error"]')?.textContent?.trim() ?? null,
  };
});
await page.screenshot({ path: '/tmp/me-page.png', fullPage: true });
fs.writeFileSync('/tmp/me-check.log', JSON.stringify(out, null, 1));
await browser.close();
