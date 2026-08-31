/* ══════════════════════════════════════════════════════════════════════
   STARS — Yale Bright Star Catalog rendered PROCEDURALLY.
   No baked sky image: the catalog (1630 stars to V 5.0) is binned into
   a 128×64 (ra,dec) cell grid packed into ONE data texture
     (uStarAtlas, 2048×(64+N)):
     rows 0..63  = cell grid, RG = [start, count] into the list
     rows 64..   = packed stars, two texels per star:
                        texel0 = (x,y,z celestial dir, linear flux)
                        texel1 = (r,g,b colour,        brightness rank)
   The shader looks up the cell for its view direction and draws each
   star in it as an analytic gaussian point — perfectly round at any
   zoom, real position, magnitude and blackbody colour.
   Stars are duplicated into neighbour cells when their visible radius
   crosses the border, so one lookup per pixel suffices.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { STARS, STAR_COUNT } from './data/stars.js';

export const CELLS_X = 128, CELLS_Y = 64, LIST_W = 2048;
const PAD_DEG = 0.2;               // star visual radius safety margin
const MAX_PER_CELL = 32;           // shader loop cap (brightest kept)

/* blackbody temperature → normalized linear RGB (Tanner Helland fit) */
function kelvinToRGB(k){
  const t = Math.min(400, Math.max(10, k / 100));
  let r, g, b;
  if (t <= 66){ r = 255; g = 99.47 * Math.log(t) - 161.12; }
  else { r = 329.7 * Math.pow(t - 60, -0.1332); g = 288.12 * Math.pow(t - 60, -0.0755); }
  if (t >= 66) b = 255;
  else if (t <= 19) b = 0;
  else b = 138.52 * Math.log(t - 10) - 305.04;
  r = Math.min(255, Math.max(0, r)); g = Math.min(255, Math.max(0, g)); b = Math.min(255, Math.max(0, b));
  const m = Math.max(r, g, b, 1);
  return [r / m, g / m, b / m];
}

export function buildStarLUT(){
  const D2R = Math.PI / 180;
  /* per-cell star lists */
  const cells = new Array(CELLS_X * CELLS_Y);
  for (let i = 0; i < cells.length; i++) cells[i] = [];

  for (let i = 0; i < STAR_COUNT; i++){
    const raD = STARS[i * 4], decD = STARS[i * 4 + 1];
    const V = STARS[i * 4 + 2], K = STARS[i * 4 + 3];
    const ra = raD * D2R, dec = decD * D2R;
    const star = {
      x: Math.cos(dec) * Math.cos(ra),          // celestial x (ra 0)
      y: Math.cos(dec) * Math.sin(ra),          // celestial y (ra 90)
      z: Math.sin(dec),                         // celestial z (pole)
      flux: Math.pow(10, -0.4 * V) * 3.0,
      col: kelvinToRGB(K),
      rank: Math.min(1, Math.max(0, (5.5 - V) / 7.0)),
      V
    };
    /* bin into every cell the padded footprint touches (ra wraps) */
    const padDec = PAD_DEG, padRa = PAD_DEG / Math.max(0.05, Math.cos(dec));
    const y0 = Math.max(0, Math.floor((decD - padDec + 90) / 180 * CELLS_Y));
    const y1 = Math.min(CELLS_Y - 1, Math.floor((decD + padDec + 90) / 180 * CELLS_Y));
    const x0 = Math.floor((raD - padRa) / 360 * CELLS_X);
    const x1 = Math.floor((raD + padRa) / 360 * CELLS_X);
    for (let cy = y0; cy <= y1; cy++)
      for (let cx = x0; cx <= x1; cx++){
        const wx = ((cx % CELLS_X) + CELLS_X) % CELLS_X;
        cells[cy * CELLS_X + wx].push(star);
      }
  }

  /* flatten: brightest first inside each cell, cap at MAX_PER_CELL */
  const idx = new Float32Array(CELLS_X * CELLS_Y * 4);
  const list = [];
  for (let c = 0; c < cells.length; c++){
    const arr = cells[c];
    arr.sort((a, b) => a.V - b.V);
    const n = Math.min(arr.length, MAX_PER_CELL);
    idx[c * 4] = list.length;
    idx[c * 4 + 1] = n;
    for (let i = 0; i < n; i++) list.push(arr[i]);
  }

  /* pack the list: 2 texels per star */
  const H = Math.max(1, Math.ceil(list.length * 2 / LIST_W));
  /* Single atlas texture: rows 0..CELLS_Y-1 hold the cell index grid,
     rows CELLS_Y.. hold the packed star list. One sampler instead of two —
     the fragment texture-unit budget on 16-unit GPUs is shared with the
     water's spectral/foam/scene samplers, so every slot counts. */
  const ATLAS_H = CELLS_Y + H;
  const data = new Float32Array(LIST_W * ATLAS_H * 4);
  for (let c = 0; c < cells.length; c++){
    const px = c % CELLS_X, py = (c / CELLS_X) | 0;
    const t = (py * LIST_W + px) * 4;
    data[t] = idx[c * 4]; data[t + 1] = idx[c * 4 + 1];
  }
  for (let i = 0; i < list.length; i++){
    const s = list[i];
    const o0 = i * 2, o1 = i * 2 + 1;              // two texels per star
    const x0 = o0 % LIST_W, y0 = ((o0 / LIST_W) | 0) + CELLS_Y;
    const x1 = o1 % LIST_W, y1 = ((o1 / LIST_W) | 0) + CELLS_Y;
    const p0 = (y0 * LIST_W + x0) * 4, p1 = (y1 * LIST_W + x1) * 4;
    data[p0] = s.x; data[p0 + 1] = s.y; data[p0 + 2] = s.z; data[p0 + 3] = s.flux;
    data[p1] = s.col[0]; data[p1 + 1] = s.col[1]; data[p1 + 2] = s.col[2]; data[p1 + 3] = s.rank;
  }

  const mk = (arr, w, h) => {
    const t = new THREE.DataTexture(arr, w, h, THREE.RGBAFormat, THREE.FloatType);
    t.magFilter = t.minFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  };
  return { atlasTex: mk(data, LIST_W, ATLAS_H) };
}
