import { chromium } from '@playwright/test';
const browser = await chromium.launch({ headless: true, executablePath: '/tmp/chromium',
  args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox','--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
page.on('pageerror', e => console.log('[pageerror]', e.message.slice(0,200)));
await page.goto('http://127.0.0.1:5173/?repro=1&scene=night&frame=12&seed=1337', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__OCEAN_REPRO__ && window.__OCEAN_REPRO__.status().ready, null, { timeout: 120000 });
const r = await page.evaluate(async () => {
  const { oceanU } = await import('/src/ocean/surface.js');
  const { SUN } = await import('/src/sky.js');
  return {
    uNight: oceanU.uNight.value, uGlitter: oceanU.uGlitter.value,
    sunNight: SUN.night, uSunColor: [...oceanU.uSunColor.value].map(v=>+v.toFixed(3)),
    uSunDir: [...oceanU.uSunDir.value].map(v=>+v.toFixed(3)),
    sameInstance: oceanU.uSunColor.value === SUN.color,
  };
});
console.log(JSON.stringify(r, null, 1));
await browser.close();
