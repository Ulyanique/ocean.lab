#!/usr/bin/env node
/* Reads the app's own WebGL2 framebuffer pixels directly (same rAF tick,
   after the app's draw) — works even when the headless compositor cannot
   commit frames (SwiftShader throughput limit in the sandbox). */
import { chromium } from '@playwright/test';
import sparticuz from '@sparticuz/chromium';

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
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errs = [];
page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
page.on('pageerror', e => errs.push('PAGEERR ' + e.message.slice(0, 200)));

await page.goto('http://127.0.0.1:4173/', { waitUntil: 'load', timeout: 120_000 });
console.log('loaded; waiting 30s for the scene to settle…');
await page.waitForTimeout(30_000);

const hud = await page.evaluate(() => ({
  fps: document.getElementById('fps')?.textContent,
  sherr: (document.getElementById('sherr')?.textContent || '').slice(0, 160),
  err: (document.getElementById('err')?.textContent || '').slice(0, 160),
  bootGone: !document.getElementById('boot'),
  webgpu: !!navigator.gpu,
}));
console.log('hud:', JSON.stringify(hud));

/* grab pixels from the app's live context */
const px = await page.evaluate((deadline) => new Promise((resolve) => {
  const cv = document.getElementById('c');
  /* same attributes as gfx.js → same context object */
  const gl = cv.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance', stencil: false });
  if (!gl) return resolve({ error: 'could not obtain the app webgl2 context' });
  let tries = 0;
  function grab() {
    tries++;
    const w = cv.width, h = cv.height;
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    /* downsample: sample every 8th pixel in a grid */
    let nonBlack = 0, total = 0, sum = 0, max = 0;
    const bright = [];
    for (let y = 0; y < h; y += 8) {
      for (let x = 0; x < w; x += 8) {
        const i = (y * w + x) * 4;
        const lum = 0.299 * buf[i] + 0.587 * buf[i + 1] + 0.114 * buf[i + 2];
        total++; sum += lum; if (lum > max) max = lum;
        if (lum > 8) {
          nonBlack++;
          if (bright.length < 10) bright.push(`${buf[i]},${buf[i + 1]},${buf[i + 2]}@${x},${y}`);
        }
      }
    }
    if (nonBlack > total * 0.05 || tries > 12) {
      return resolve({ w, h, tries, nonBlack, total, pct: (100 * nonBlack / total).toFixed(1), meanLum: (sum / total).toFixed(1), maxLum: max.toFixed(0), samples: bright });
    }
    requestAnimationFrame(grab);
  }
  requestAnimationFrame(grab);
}), Date.now() + 60_000);

console.log('\n── FRAMEBUFFER PIXELS ──');
console.log(JSON.stringify(px, null, 2));
console.log('\nconsole/page errors:', errs.length ? [...new Set(errs)].slice(0, 5) : 'none');
await browser.close();
