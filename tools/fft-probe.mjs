/* Live FFT-displacement probe: load the night repro, then read the centre
   of each cascade's displacement texture twice, ~1.5 s apart.  Non-zero,
   changing values = the FFT sim is alive; all-zero = the sim output is
   dead in this scene. */
import { chromium } from '@playwright/test';
const scene = process.argv[2] || 'night';
const browser = await chromium.launch({
  headless: true, executablePath: '/tmp/chromium',
  args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox','--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
page.on('pageerror', e => console.log('[pageerror]', e.message.slice(0,200)));
await page.goto(`http://127.0.0.1:5173/?repro=1&scene=${scene}&frame=12&seed=1337`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__OCEAN_REPRO__ && window.__OCEAN_REPRO__.status().ready,
  null, { timeout: Number(process.env.PROBE_TIMEOUT || 120000) });
const read = () => page.evaluate(async () => {
  const { probeHeight } = await import('/src/ocean/sim.js');
  // the probe is async: call it at a fixed point several frames in a row
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const vals = [];
  for (let i = 0; i < 24; i++){
    probeHeight(300, 520); // camera XZ in the night scene
    await new Promise(r => requestAnimationFrame(r));
    vals.push(+probeHeight(300, 520).toFixed(3));
  }
  const uniq = [...new Set(vals)];
  return { vals: vals.slice(0, 8), uniqCount: uniq.length, min: Math.min(...vals), max: Math.max(...vals) };
});
const a = await read();
console.log('night probeHeight x24 @cam:', JSON.stringify(a));
await browser.close();
