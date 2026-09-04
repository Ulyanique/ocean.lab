import { chromium } from '@playwright/test';
const browser = await chromium.launch({ headless: true, executablePath: '/tmp/chromium',
  args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox','--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
page.on('pageerror', e => console.log('[pageerror]', e.message.slice(0,200)));
await page.goto('http://127.0.0.1:5173/?repro=1&scene=storm&frame=12&seed=1337', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__OCEAN_REPRO__ && window.__OCEAN_REPRO__.status().ready, null, { timeout: 180000 });
const st = await page.evaluate(() => JSON.parse(JSON.stringify(window.__OCEAN_REPRO__.status())));
console.log('storm status:', JSON.stringify({ flash: st.weather?.flash, wet: st.weather?.wet, rain: 'see P', err: st.error }));
await browser.close();
