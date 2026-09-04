#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   GOLDEN-FRAME REGRESSION GATE — the obligatory browser diff of Phase 0.

   For each promoted golden frame (tools/golden/<scene>.ldr.rgba) it captures
   a fresh deterministic frame through the real renderer (pxprobe on the
   production preview build) and compares it perceptually with the committed
   baseline using CIEDE2000 / SSIM / RMSE thresholds from manifest.json.

   Usage:
     node tools/golden-check.mjs                 # every scene with a golden
     node tools/golden-check.mjs --scene overcast
     node tools/golden-check.mjs --scenes overcast,shore,underwater
     node tools/golden-check.mjs --url http://127.0.0.1:5173   # dev server

   Exit code: 0 = all within thresholds, 1 = regression or missing golden.
   ══════════════════════════════════════════════════════════════════════ */
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareRgba, readGoldenRgba } from './lib/image.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const goldenDir = join(here, 'golden');
const manifest = JSON.parse(readFileSync(join(goldenDir, 'manifest.json'), 'utf8'));

/* ── CLI ─────────────────────────────────────────────────────────────── */
const argv = process.argv.slice(2);
function arg(k){ const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] ? argv[i + 1] : null; }
const base = arg('url') || 'http://127.0.0.1:4173/';
/* A golden may be committed as PNG (preferred: ~10x smaller and reviewable
   in the diff) or as a legacy raw .rgba dump. */
const hasGolden = id => existsSync(join(goldenDir, id + '.ldr.png'))
                     || existsSync(join(goldenDir, id + '.ldr.rgba'));
const scenes = manifest.scenes.filter(hasGolden);
if (arg('scene')) {
  const s = arg('scene');
  if (!scenes.includes(s)) {
    console.error(`no golden promoted for scene "${s}". Promoted: ${scenes.join(', ') || '(none)'}`);
    process.exit(1);
  }
  scenes.length = 0; scenes.push(s);
} else if (arg('scenes')) {
  const want = arg('scenes').split(',').map(s => s.trim());
  for (const s of want) {
    if (!manifest.scenes.includes(s)) { console.error(`unknown scene "${s}"`); process.exit(1); }
    if (!hasGolden(s)) { console.error(`no golden promoted for "${s}"`); process.exit(1); }
  }
  scenes.length = 0; scenes.push(...want);
}
if (!scenes.length) {
  console.error('no golden frames promoted yet — run `npm run reference` and promote tools/probe-out/reference/*.ldr.rgba into tools/golden/');
  process.exit(1);
}

const { width, height, captureFrame: frame, seed, thresholds } = manifest;

/* ── server: reuse a running preview, else start one ─────────────────── */
async function waitServer(url){
  const until = Date.now() + 60_000;
  while (Date.now() < until){
    try { const r = await fetch(url); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}
let server = null;
try { await waitServer(base); }
catch {
  /* The gate deliberately runs against the PRODUCTION build, not the dev
     server: minification and the Vite transform chain can both alter shader
     strings, and a golden that only holds for `vite dev` guards nothing that
     ships. Fail with an actionable message instead of a bare timeout. */
  if (!existsSync(join(here, '../dist/index.html')))
    throw new Error('no production build found — run `npm run build` first '
      + '(the golden gate compares against dist/, not the dev server)');
  const vite = join(here, '../node_modules/vite/bin/vite.js');
  server = spawn(process.execPath, [vite, 'preview', '--host', '127.0.0.1', '--port', '4173', '--strictPort'],
    { cwd: join(here, '..'), stdio: ['ignore', 'ignore', 'inherit'] });
  await waitServer(base);
}

/* ── capture + compare ───────────────────────────────────────────────── */
const outDir = mkdtempSync(join(tmpdir(), 'ocean-golden-'));
const pxprobe = join(here, 'pxprobe.mjs');
/* pxprobe takes one --scene at a time (or --all); run it per scene so a
   single-scene CI slice stays cheap. */
console.log(`capturing ${scenes.length} scene(s) at ${base} …`);
for (const s of scenes){
  await new Promise((resolve, reject) => {
    const args = [pxprobe, '--url', base, '--out', outDir, '--scene', s,
      '--frame', String(frame), '--seed', String(seed),
      '--width', String(width), '--height', String(height)];
    const p = spawn(process.execPath, args, { cwd: join(here, '..'), stdio: ['ignore', 'inherit', 'inherit'] });
    p.on('exit', code => code === 0 ? resolve() : reject(new Error(`pxprobe exited ${code} for ${s}`)));
  });
}

const results = [];
let failed = 0;
for (const s of scenes){
  const a = readGoldenRgba(join(goldenDir, s)).data;
  const freshBuf = readFileSync(join(outDir, s + '.ldr.rgba'));
  const b = new Uint8Array(freshBuf.buffer, freshBuf.byteOffset, freshBuf.byteLength);
  if (a.length !== b.length)
    throw new Error(`${s}: golden is ${a.length} bytes but the capture is ${b.length} — `
      + `re-promote the golden at ${width}x${height}`);
  const r = compareRgba(a, b, width, height);
  const ok = r.rmse <= thresholds.rmse && r.p95DeltaE <= thresholds.p95DeltaE2000 && r.ssim >= thresholds.ssim;
  if (!ok) failed++;
  results.push({ scene: s, ...r, ok });
  console.log(`  ${ok ? '✓' : '✗'} ${s.padEnd(12)} rmse=${r.rmse.toFixed(5)}  p95ΔE=${r.p95DeltaE.toFixed(3)}  ssim=${r.ssim.toFixed(5)}`);
}

rmSync(outDir, { recursive: true, force: true });
if (server) server.kill();

console.log(`\n${scenes.length - failed}/${scenes.length} scenes within thresholds `
  + `(rmse≤${thresholds.rmse}, p95ΔE≤${thresholds.p95DeltaE2000}, ssim≥${thresholds.ssim})`);
process.exit(failed ? 1 : 0);
