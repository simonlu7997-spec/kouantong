import { chromium } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await page.goto('http://127.0.0.1:3401/shop', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1000);
const info = await page.evaluate(() => {
  const app = document.querySelector('.bx-app');
  const root = document.getElementById('root');
  const rules = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let list;
    try { list = sheet.cssRules; } catch { continue; }
    for (const rule of Array.from(list)) {
      if (rule.selectorText && /\.bx-app|\.ktt-app|#root|body/.test(rule.selectorText)) {
        rules.push(rule.selectorText + ' { ' + rule.style.cssText.slice(0, 160) + ' }');
      }
    }
  }
  return {
    className: app ? app.className : null,
    inlineStyle: app ? app.getAttribute('style') : null,
    computedWidth: app ? getComputedStyle(app).width : null,
    computedDisplay: app ? getComputedStyle(app).display : null,
    rootWidth: root ? getComputedStyle(root).width : null,
    rootDisplay: root ? getComputedStyle(root).display : null,
    bodyDisplay: getComputedStyle(document.body).display,
    parentTag: app && app.parentElement ? app.parentElement.tagName + '#' + app.parentElement.id : null,
    rules,
  };
});
console.log(JSON.stringify(info, null, 1));
await browser.close();
