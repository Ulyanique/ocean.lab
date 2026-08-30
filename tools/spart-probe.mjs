#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   BLACK-SCREEN PROBE — boots the production build in the portable
   sparticuz Chromium (headless shell + ANGLE/SwiftShader) and reports:
     • every console message (all levels)
     • every uncaught page error (with stack)
     • HUD state: #boot gone? #fps? #sherr strip? #err box? #bootmsg?
     • canvas pixel stats (share of non-black pixels, mean brightness)
     • screenshots: boot frame + final frame
   Usage:  node tools/spart-probe.mjs [url]
   ══════════════════════════════════════════════════════════════════════ */
import { chromium } from '@playwright/test';
import sparticuz from '@sparticuz/chromium';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const url = process.argv[2] || 'http://127.0.0.1:4173/';
const outDir = join(dirname(fileURLToPath(import.meta.url)), 'probe-out');
mkdirSync(outDir, { recursive: true });

/* ── launch the portable browser ─────────────────────────────────────── */
const executablePath = await sparticuz.executablePath();
const env = {
  ...process.env,
  LD_LIBRARY_PATH: ['/tmp/al2023-inspect/lib', '/tmp'].concat(process.env.LD_LIBRARY_PATH || []).join(':'),
  FONTCONFIG_PATH: process.env.FONTCONFIG_PATH || '/tmp/fonts',
  HOME: process.env.HOME || '/tmp',
};
/* curated flag set from sparticuz.args minus what conflicts with Playwright */
const args = sparticuz.args
  .filter(a => !a.startsWith('--single-process') && !a.startsWith('--headless') && !a.startsWith('--in-process-gpu'))
  .concat(['--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']);

console.log('executable:', executablePath);
console.log('version check:', executablePath && existsSync(executablePath) ? 'ok' : 'MISSING');

const browser = await chromium.launch({
  headless: true,
  executablePath,
  args,
  env,
  timeout: 60_000,
});

const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

const logs = [];
page.on('console', m => logs.push(`[console.${m.type()}] ${m.text()}`));
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}\n${(e.stack || '').split('\n').slice(0, 5).join('\n')}`));
page.on('requestfailed', r => {
  const f = r.failure();
  logs.push(`[requestfailed] ${r.url()} — ${f ? f.errorText : '?'}`);
});

console.log('navigating to', url);
await page.goto(url, { waitUntil: 'load', timeout: 120_000 });
await page.waitForTimeout(3_000);
await page.screenshot({ path: join(outDir, '01-after-load.png') });

/* SwiftShader is slow — give the app a generous time to compile + render */
console.log('waiting 30s for frames…');
await page.waitForTimeout(30_000);

const hud = await page.evaluate(() => {
  const g = id => { const el = document.getElementById(id); return el ? { exists: true, text: (el.textContent || '').trim().slice(0, 400), display: getComputedStyle(el).display, opacity: getComputedStyle(el).opacity } : { exists: false }; };
  const c = document.getElementById('c');
  return {
    boot: g('boot'), bootmsg: g('bootmsg'), err: g('err'), sherr: g('sherr'),
    fps: g('fps'), chipFps: g('chip-fps'),
    canvas: c ? { w: c.width, h: c.height, cssW: c.clientWidth, cssH: c.clientHeight } : null,
    webgl2: (() => { try { const t = document.createElement('canvas'); return !!t.getContext('webgl2'); } catch { return false; } })(),
    webgpu: !!(navigator.gpu),
    title: document.title,
  };
});
console.log('\n── HUD ──');
console.log(JSON.stringify(hud, null, 2));

const shot = await page.screenshot({ path: join(outDir, '02-final.png') });

/* ── canvas pixel stats from the screenshot (pure-node PNG decode) ───── */
function decodePng(buf) {
  let pos = 8, w = 0, h = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0;
  if (!channels || bitDepth !== 8) throw new Error('unsupported PNG (bitDepth=' + bitDepth + ', colorType=' + colorType + ')');
  const stride = w * channels;
  const out = Buffer.alloc(h * stride);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[y * stride + x - channels] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = (x >= channels && y > 0) ? out[(y - 1) * stride + x - channels] : 0;
      out[y * stride + x] = row[x] + (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? paeth(a, b, c) : 0) & 255;
    }
  }
  return { w, h, channels, data: out };
}

const { w, h, channels, data } = decodePng(shot);
let nonBlack = 0, sum = 0, max = 0;
const samples = [];
for (let y = 0; y < h; y += 4) {
  for (let x = 0; x < w; x += 4) {
    const i = (y * w + x) * channels;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    sum += lum;
    if (lum > max) max = lum;
    if (lum > 8) { nonBlack++; samples.push(`${r},${g},${b}@${x},${y}`); }
  }
}
const total = Math.ceil(h / 4) * Math.ceil(w / 4);
console.log('\n── PIXELS (screenshot) ──');
console.log(`size ${w}x${h}, nonBlack=${nonBlack}/${total} (${(100 * nonBlack / total).toFixed(1)}%), meanLum=${(sum / total).toFixed(1)}, maxLum=${max.toFixed(0)}`);
console.log('sample non-black pixels:', samples.slice(0, 8).join('  ') || '(none — the screen IS black)');

console.log('\n── LOGS (' + logs.length + ') ──');
for (const l of logs) console.log(l.slice(0, 1000));

writeFileSync(join(outDir, 'logs.txt'), logs.join('\n') + '\n');
console.log('\nscreenshots + logs →', outDir);
await browser.close();
