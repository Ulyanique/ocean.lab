/* Visual probe: load the real app in portable Chromium (SwiftShader WebGL2),
   wait for boot, then capture a grid of scenes / camera positions to
   tools/probe-out/shots/. Also collects console errors and shader errors. */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const OUT = 'tools/probe-out/shots';
mkdirSync(OUT, { recursive: true });

const CASES = JSON.parse(process.env.CASES || '[]');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/';

const browser = await chromium.launch({
  headless: true,
  /* Portable Sparticuz Chromium (repo devDependency). Same fallback recipe
     as tools/pxprobe.mjs: inflate the bundled NSS/NSPR libs and point
     LD_LIBRARY_PATH at them when the host has no system Chromium. */
  executablePath: process.env.CHROME_PATH || undefined,
  env: process.env.LD_LIBRARY_PATH ? process.env : undefined,
  args: [
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--disable-gpu-sandbox', '--disable-dev-shm-usage', '--no-sandbox',
    '--enable-webgl', '--ignore-gpu-blocklist',
  ],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

const problems = [];
page.on('console', m => {
  const t = m.type();
  if (t === 'error' || t === 'warning') problems.push(`[${t}] ${m.text().slice(0, 400)}`);
});
page.on('pageerror', e => problems.push(`[pageerror] ${e.message.slice(0, 400)}`));

for (const c of CASES) {
  const url = BASE + (c.q || '');
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    // wait for boot marker (canvas + hud appear), then let frames accumulate
    await page.waitForSelector('canvas', { timeout: 90000 });
    await page.waitForTimeout(c.wait || 9000);
    if (c.script) await page.evaluate(c.script);
    if (c.waitAfter) await page.waitForTimeout(c.waitAfter);
    const path = `${OUT}/${c.name}.png`;
    await page.screenshot({ path });
    const hud = await page.evaluate(() => {
      const el = document.querySelector('#hud') || document.body;
      return (el.innerText || '').slice(0, 300);
    });
    const errs = await page.evaluate(() => {
      const el = document.querySelector('#sherr');
      return el ? el.innerText.slice(0, 500) : '';
    });
    console.log(`== ${c.name} shot saved${hud ? `\n   hud: ${hud.replace(/\n/g, ' | ').slice(0, 220)}` : ''}${errs ? `\n   SHADER ERR: ${errs.replace(/\n/g, ' | ')}` : ''}`);
  } catch (e) {
    console.log(`== ${c.name} FAILED: ${e.message.slice(0, 300)}`);
    problems.push(`case ${c.name}: ${e.message}`);
  }
}
if (problems.length) {
  console.log('\n---- console problems ----');
  const seen = new Set();
  for (const p of problems) { if (!seen.has(p)) { seen.add(p); console.log(p); } }
} else console.log('\nno console errors/warnings');
await browser.close();
