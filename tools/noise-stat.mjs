#!/usr/bin/env node
/* Neighbour-difference noise statistic per buffer for a pxprobe scene.
   usage: node tools/noise-stat.mjs <dir> <scene> [x0 x1 y0 y1] (screen coords, y down) */
import fs from 'node:fs';
const [,, dir, scene, ...rest] = process.argv;
const j = JSON.parse(fs.readFileSync(`${dir}/${scene}.json`, 'utf8'));
const W = j.status.width, H = j.status.height;
const [x0, x1, y0, y1] = rest.length === 4 ? rest.map(Number) : [40, W - 40, 20, Math.floor(H*0.33)];
const rd = n => { const b = fs.readFileSync(`${dir}/${scene}.${n}.f32`); return new Float32Array(b.buffer, b.byteOffset, b.byteLength/4); };
function stat(a, ch){
  let s = 0, m = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1 - 1; x++){
    const yy = H - 1 - y; const i = (yy*W + x)*4 + ch; s += Math.abs(a[i] - a[i + 4]); m += a[i]; n++; }
  return { mean: m/n, nbr: s/n, rel: m > 1e-6 ? s/m : 0 };
}
const out = {};
for (const [name, ch] of [['hdr',1],['cloud',1],['cloud',3],['fog',1],['fog',3],['skyScreen',1]]){
  try { const a = rd(name); const r = stat(a, ch); out[`${name}.${'rgba'[ch]}`] = `mean ${r.mean.toFixed(3)} nbr ${r.nbr.toFixed(4)} rel ${(r.rel*100).toFixed(1)}%`; }
  catch (e){ out[`${name}.${'rgba'[ch]}`] = 'n/a'; }
}
const l = fs.readFileSync(`${dir}/${scene}.ldr.rgba`);
{ let s = 0, m = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1 - 1; x++){
    const yy = H - 1 - y; const i = (yy*W + x)*4; const L = k => 0.2126*l[k] + 0.7152*l[k+1] + 0.0722*l[k+2];
    s += Math.abs(L(i) - L(i + 4)); m += L(i); n++; }
  out['ldr.Y'] = `mean ${(m/n).toFixed(1)} nbr ${(s/n).toFixed(2)}`; }
console.log(`${scene} region x[${x0},${x1}) y[${y0},${y1})`);
for (const k in out) console.log('  ' + k.padEnd(12) + out[k]);
