import { chromium } from '@playwright/test';
const browser = await chromium.launch({
  headless: true, executablePath: '/tmp/chromium',
  args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox','--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
page.on('pageerror', e => console.log('[pageerror]', e.message.slice(0,200)));
page.on('console', m => { if (m.type() === 'error') console.log('[console]', m.text().slice(0,300)); });
await page.goto('http://127.0.0.1:5173/?repro=1&scene=daylight&frame=12&seed=1337', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 6; i++) {
  await page.waitForTimeout(8000);
  const st = await page.evaluate(() => ({
    boot: document.querySelector('#boot')?.textContent?.slice(0, 80) || null,
    bootShown: document.querySelector('#boot')?.style?.display !== 'none',
    sherr: (document.querySelector('#sherr')?.innerText || '').slice(0, 300),
    status: window.__OCEAN_REPRO__ ? JSON.parse(JSON.stringify(window.__OCEAN_REPRO__.status())).error || 'ok' : 'no-api',
  }));
  console.log(i, JSON.stringify(st));
}
await browser.close();
