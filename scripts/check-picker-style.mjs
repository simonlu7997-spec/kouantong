import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/ride', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(2500);
await page.getByTestId('ride-pick-origin').click();
await page.waitForTimeout(3000);
const s = await page.evaluate(() => {
  const picker = document.querySelector('[data-testid="ride-map-picker"]');
  const rows = picker ? Array.from(picker.querySelectorAll('.ride-row')) : [];
  const style = (el) => { if (!el) return null; const c = getComputedStyle(el); return { fs: c.fontSize, h: Math.round(el.getBoundingClientRect().height), w: Math.round(el.getBoundingClientRect().width) }; };
  const chips = picker ? Array.from(picker.querySelectorAll('.qchip')) : [];
  return {
    pickerRows: rows.length,
    rowSizes: rows.map((r) => Math.round(r.getBoundingClientRect().height)),
    chipSizes: chips.map(style),
    searchLabel: picker?.querySelector('.ride-row__label')?.textContent?.trim() ?? null,
    searchInput: style(picker?.querySelector('[data-testid="ride-map-search-input"]')),
    originInput: style(document.querySelector('[data-testid="ride-origin"]')),
  };
});
fs.writeFileSync('/tmp/picker-style.log', JSON.stringify(s, null, 1));
await page.screenshot({ path: '/tmp/picker-style.png', fullPage: true });
await browser.close();
