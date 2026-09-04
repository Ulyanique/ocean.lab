import { chromium } from '@playwright/test';
const scene = process.argv[2] || 'night';
const frame = process.argv[3] || '12';
const browser = await chromium.launch({ headless: true, executablePath: '/tmp/chromium',
  args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox','--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
page.on('pageerror', e => console.log('[pageerror]', e.message.slice(0,200)));
await page.goto(`http://127.0.0.1:5173/?repro=1&scene=${scene}&frame=${frame}&seed=1337`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__OCEAN_REPRO__ && window.__OCEAN_REPRO__.status().ready, null, { timeout: Number(process.env.PROBE_TIMEOUT||120000) });
const st = await page.evaluate(() => JSON.parse(JSON.stringify(window.__OCEAN_REPRO__.status())));
console.log(JSON.stringify({ sun: st.sun, water: st.water, weather: st.weather, error: st.error }, null, 1));
await browser.close();
