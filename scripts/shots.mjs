import { chromium } from '@playwright/test';

const BASE = 'http://127.0.0.1:3401';
const OUT = process.argv[2] ?? '/tmp/shots-after';
const screens = [
  { name: 'home', path: '/' },
  { name: 'chat', path: '/chat' },
  { name: 'stay', path: '/stay' },
  { name: 'shop', path: '/shop' },
  { name: 'ride', path: '/ride' },
];

const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'zh-CN' });
const page = await context.newPage();
const report = [];
for (const s of screens) {
  await page.goto(BASE + s.path, { waitUntil: 'networkidle' }).catch(() => {});
  await page.waitForTimeout(1200);
  await page.screenshot({ path: OUT + '/' + s.name + '.png' });
  const metrics = await page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const field = document.querySelector('.field');
    const voice = document.querySelector('.bx-voice');
    let overlap = null;
    if (field && voice) {
      const a = field.getBoundingClientRect();
      const b = voice.getBoundingClientRect();
      overlap = Math.round(a.right - b.left);
    }
    const brand = document.querySelector('.brand-name');
    return {
      field: rect('.field'),
      voice: rect('.bx-voice'),
      fieldVoiceOverlapPx: overlap,
      brandLines: brand ? Math.round(brand.getBoundingClientRect().height / parseFloat(getComputedStyle(brand).lineHeight || '20')) : null,
      scrollWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.clientWidth,
      skeletons: document.querySelectorAll('.sk').length,
    };
  });
  report.push({ screen: s.name, ...metrics });
}
console.log(JSON.stringify(report, null, 1));
await browser.close();
