import { chromium, devices } from '@playwright/test';
import fs from 'node:fs';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/ride', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(3000);
const s = await page.evaluate(() => {
  const row = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
  const inputStyle = (sel) => { const el = document.querySelector(sel); if (!el) return null; const cs = getComputedStyle(el); return { fontSize: cs.fontSize, height: cs.height, borderRadius: cs.borderRadius }; };
  return {
    originRow: row('[data-testid="ride-origin-row"]'),
    destRow: row('[data-testid="ride-destination-row"]'),
    phoneRow: row('[data-testid="ride-phone-row"]'),
    labels: Array.from(document.querySelectorAll('.ride-row__label')).map((e) => e.textContent),
    originInput: inputStyle('[data-testid="ride-origin"]'),
    phoneInput: inputStyle('[data-testid="ride-phone"]'),
    formHeight: Math.round(document.querySelector('.card.ride-card')?.getBoundingClientRect().height ?? 0),
  };
});
fs.writeFileSync('/tmp/ride-form.log', JSON.stringify(s, null, 1));
await page.screenshot({ path: '/tmp/ride-form.png', fullPage: true });
await browser.close();
