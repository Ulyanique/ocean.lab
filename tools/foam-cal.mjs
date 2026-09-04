#!/usr/bin/env node
/* Foam-coverage sweep (Monahan calibration): run a repro scene at a range of
   λmin thresholds and report meanFoam (≡ whitecap fraction W) + coverage.
   Usage: node tools/foam-cal.mjs [scene] thresh[/strength] ...
   A fresh browser is launched per point (swiftshader GPU process is unstable
   across many page reloads). */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { launchChromium } from './sparticuz.mjs';

const cwd = process.cwd();
const base = 'http://127.0.0.1:4179';
const vite = path.resolve('node_modules/vite/bin/vite.js');
const server = spawn(process.execPath, [vite, '--host', '127.0.0.1', '--port', '4179', '--strictPort'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
server.stderr.on('data', d => process.stderr.write('[vite] ' + d));
const until = Date.now() + 60000;
while (Date.now() < until) { try { const r = await fetch(base); if (r.ok) break; } catch {} await new Promise(r => setTimeout(r, 150)); }

async function launchBrowser(){
  /* Shared launcher: system Chromium first, then the portable Sparticuz
     build with its bundled NSS/NSPR + SwiftShader libs extracted.
     See tools/sparticuz.mjs. */
  return launchChromium({ headless: true, timeout: 60_000 });
}

const argv = process.argv.slice(2);
const scene = argv[0] && !argv[0].includes('/') && !argv[0].includes('@') && !argv[0].startsWith('--')
  ? argv.shift() : 'sun-gaze';
/* points: thresh[/strength][@wind][#frame], e.g. "0.72@8" or "0.72/1.5@11#300". */
const points = argv.length ? argv : ['0.80', '0.85', '0.90'];

try {
  for (const spec of points){
    const [threshPart0, framePart] = spec.split('#');
    const [threshPart, windPart] = threshPart0.split('@');
    const [t, s] = threshPart.split('/');
    const wind = windPart || null;
    const frame = framePart || '48';
    const browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
    const url = new URL(base);
    url.searchParams.set('repro', '1');
    url.searchParams.set('scene', scene);
    url.searchParams.set('frame', frame);
    url.searchParams.set('seed', '1337');
    /* The tool's "thresh" is the *absolute* breaking threshold λT.  stepFoam
       treats P.foamThreshold as the threshold at U10 = 11 m/s and adds the
       calibrated wind slope (FOAM_LAMBDA_T_SLOPE = 0.0047 / (m/s)), so we
       invert that here. */
    const SLOPE = 0.0034, REF = 11.0;
    const tAbs = parseFloat(t);
    const tSet = wind ? (tAbs - SLOPE * (parseFloat(wind) - REF)).toFixed(4) : t;
    url.searchParams.set('foamThresh', tSet);
    if (s) url.searchParams.set('foamStrength', s);
    if (wind) url.searchParams.set('wind', wind);
    try {
      await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.waitForFunction(() => { const st = window.__OCEAN_REPRO__?.status(); return !!(st && (st.ready || st.error)); }, null, { timeout: 900000 });
      const status = await page.evaluate(() => window.__OCEAN_REPRO__.status());
      if (status.error) throw new Error(status.error);
      const m = await page.evaluate(() => window.__OCEAN_REPRO__.metrics('normalFoam'));
      const f = m.normalFoam;
      console.log(`[${scene}]${wind ? ` wind=${wind}` : ''}${frame !== '48' ? ` frame=${frame}` : ''} λT=${t} strength=${s || 'default'}: meanFoam=${(f.meanFoam * 100).toFixed(3)}%  f05=${(f.foamCoverage05 * 100).toFixed(2)}%  f25=${(f.foamCoverage25 * 100).toFixed(2)}%`);
    } catch (e) {
      console.error(`[${scene}] thresh=${t}: FAILED: ${e.message}`);
    } finally {
      await browser.close().catch(() => {});
    }
  }
} finally {
  server.kill();
}
