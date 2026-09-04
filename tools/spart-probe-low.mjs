#!/usr/bin/env node
/* Pixel verification with a MINIMAL scene (no island/IBL/SSR/bloom/boat,
   scale 0.4) so software SwiftShader in the sandbox can actually finish
   frames. The full-quality path is validated separately: all shaders
   compile and the app runs without a single error. */
import { chromium } from '@playwright/test';
import sparticuz from '@sparticuz/chromium';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const outDir = join(dirname(fileURLToPath(import.meta.url)), 'probe-out');
mkdirSync(outDir, { recursive: true });

const lowSettings = JSON.stringify({
  Q: { scale: 0.4, auto: false, simRate: 15, cascades: 2, ssrSteps: 4, bloomLevels: 2, meshRings: 120, meshSegs: 200, gerstner: true, targetFps: 60 },
  F: { waves: true, ripples: false, foam: true, swell2: true, island: false, buoys: false, boat: false, birds: false, audio: false, ssr: false, sss: false, refraction: false, glitter: true, caustics: false, godRays: false, bloom: false, vignette: false, probe: false, sky: true, starsCat: false },
  B: { tonemap: 'aces', clouds: 'fbm2d' },
});

const exe = await sparticuz.executablePath();
const env = {
  ...process.env,
  LD_LIBRARY_PATH: ['/tmp/al2023-inspect/lib', '/tmp'].concat(process.env.LD_LIBRARY_PATH || []).join(':'),
  FONTCONFIG_PATH: process.env.FONTCONFIG_PATH || '/tmp/fonts',
};
const args = sparticuz.args
  .filter(a => !a.startsWith('--single-process') && !a.startsWith('--headless') && !a.startsWith('--in-process-gpu'))
  .concat(['--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']);

const browser = await chromium.launch({ headless: true, executablePath: exe, args, env, timeout: 60_000 });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
await page.addInitScript((s) => {
  localStorage.setItem('ocean.lab.settings.v1', s);
}, lowSettings);
const errs = [];
page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
page.on('pageerror', e => errs.push('PAGEERR ' + e.message.slice(0, 200)));

await page.goto('http://127.0.0.1:4173/', { waitUntil: 'load', timeout: 120_000 });
console.log('loaded; waiting 40s for first real frame on SwiftShader…');
await page.waitForTimeout(40_000);

const hud = await page.evaluate(() => ({
  fps: document.getElementById('fps')?.textContent,
  stat: (document.getElementById('stat')?.textContent || '').slice(0, 100),
  sherr: (document.getElementById('sherr')?.textContent || '').slice(0, 160),
  err: (document.getElementById('err')?.textContent || '').slice(0, 160),
}));
console.log('hud:', JSON.stringify(hud));

/* pixels from the app's own context */
const px = await page.evaluate(() => new Promise((resolve) => {
  const cv = document.getElementById('c');
  const gl = cv.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance', stencil: false });
  if (!gl) return resolve({ error: 'no ctx' });
  let tries = 0;
  function grab() {
    tries++;
    const w = cv.width, h = cv.height;
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let nonBlack = 0, total = 0, sum = 0, max = 0;
    const bright = [];
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        const i = (y * w + x) * 4;
        const lum = 0.299 * buf[i] + 0.587 * buf[i + 1] + 0.114 * buf[i + 2];
        total++; sum += lum; if (lum > max) max = lum;
        if (lum > 8) { nonBlack++; if (bright.length < 8) bright.push(`${buf[i]},${buf[i + 1]},${buf[i + 2]}@${x},${y}`); }
      }
    }
    if (nonBlack > total * 0.05 || tries > 10)
      return resolve({ canvas: w + 'x' + h, tries, pct: (100 * nonBlack / total).toFixed(1), meanLum: (sum / total).toFixed(1), maxLum: max.toFixed(0), samples: bright });
    requestAnimationFrame(grab);
  }
  requestAnimationFrame(grab);
}));
console.log('\n── FRAMEBUFFER PIXELS ──');
console.log(JSON.stringify(px, null, 2));

/* also try a compositor screenshot now (may still starve — fine if so) */
try {
  await page.screenshot({ path: join(outDir, 'low-final.png'), timeout: 15_000 });
  console.log('\ncompositor screenshot: OK →', join(outDir, 'low-final.png'));
} catch (e) {
  console.log('\ncompositor screenshot: hung (SwiftShader throughput — expected in sandbox)');
}

console.log('console/page errors:', errs.length ? [...new Set(errs)].slice(0, 5) : 'none');
await browser.close();
