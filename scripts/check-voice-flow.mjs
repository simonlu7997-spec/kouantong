import { chromium, devices } from '@playwright/test';
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN', permissions: ['microphone'] });
const page = await context.newPage();
const logs = [];
page.on('console', (m) => logs.push('console:' + m.type() + ':' + m.text().slice(0, 200)));
page.on('response', async (r) => {
  if (r.url().includes('/voice/transcriptions')) {
    let body = '';
    try { body = (await r.text()).slice(0, 300); } catch { body = '<no body>'; }
    logs.push('resp ' + r.status() + ' ' + body);
  }
});
page.on('requestfailed', (r) => { if (r.url().includes('/voice')) logs.push('reqfail ' + r.url() + ' ' + r.failure()?.errorText); });

await page.goto('http://127.0.0.1:3401/', { waitUntil: 'networkidle' }).catch(() => {});
await page.waitForTimeout(1200);
await page.getByTestId('home-ask-voice').click();
await page.waitForTimeout(2500);
const stateAfterStart = await page.evaluate(() => ({
  pressed: document.querySelector('[data-testid="home-ask-voice"]')?.getAttribute('aria-pressed'),
  notice: document.querySelector('[data-testid="home-voice-notice"]')?.textContent ?? null,
}));
await page.getByTestId('home-ask-voice').click();
await page.waitForTimeout(6000);
const stateAfterStop = await page.evaluate(() => ({
  url: location.pathname,
  pressed: document.querySelector('[data-testid="home-ask-voice"]')?.getAttribute('aria-pressed'),
  notice: document.querySelector('[data-testid="home-voice-notice"]')?.textContent ?? null,
}));
console.log(JSON.stringify({ stateAfterStart, stateAfterStop, logs }, null, 1));
await browser.close();
