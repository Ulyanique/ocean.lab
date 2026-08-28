/* ══════════════════════════════════════════════════════════════════════
   STARS — bakes the Yale Bright Star Catalog (1630 stars to V 5.0) into
   an HDR equirectangular texture in equatorial coordinates.
   R,G,B = linear flux · blackbody colour from the catalog temperature;
   A     = "rank" (brightness class) used for the twilight fade-in order.
   The shader samples it through uStarRot, so the real sky wheels around
   the celestial pole with sidereal time.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { STARS, STAR_COUNT } from './data/stars.js';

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

/* stars brighter than this are drawn analytically in the shader —
   at texture resolution they collapse into blocky blobs */
export const BRIGHT_V_LIMIT = 2.0;

/* the 50 brightest stars as celestial-frame unit vectors + colour.
   Returns { dirs: Vector4[50] (xyz dir, w flux), cols: Vector4[50]
   (rgb colour, w rank) } ready to upload as uniforms. */
export function buildBrightStars(THREE_NS){
  const dirs = [], cols = [];
  const D2R = Math.PI / 180;
  for (let i = 0; i < STAR_COUNT && dirs.length < 50; i++){
    const ra = STARS[i * 4] * D2R, dec = STARS[i * 4 + 1] * D2R;
    const V = STARS[i * 4 + 2], K = STARS[i * 4 + 3];
    if (V > BRIGHT_V_LIMIT) continue;            // catalog is V-sorted, but be safe
    const [cr, cg, cb] = kelvinToRGB(K);
    const rank = Math.min(1, Math.max(0, (5.5 - V) / 7.0));
    dirs.push(new THREE_NS.Vector4(
      Math.cos(dec) * Math.cos(ra),              // celestial x (ra 0)
      Math.cos(dec) * Math.sin(ra),              // celestial y (ra 90)
      Math.sin(dec),                             // celestial z (pole)
      Math.pow(10, -0.4 * V) * 3.0));
    cols.push(new THREE_NS.Vector4(cr, cg, cb, rank));
  }
  while (dirs.length < 50){                      // pad (flux 0 → skipped)
    dirs.push(new THREE_NS.Vector4(0, 0, 1, 0));
    cols.push(new THREE_NS.Vector4(0, 0, 0, 0));
  }
  return { dirs, cols };
}

export function buildStarTexture(W = 2048, H = 1024){
  const acc = new Float32Array(W * H * 4);
  const D2R = Math.PI / 180;
  for (let i = 0; i < STAR_COUNT; i++){
    const ra = STARS[i * 4], dec = STARS[i * 4 + 1], V = STARS[i * 4 + 2], K = STARS[i * 4 + 3];
    if (V <= BRIGHT_V_LIMIT) continue;           // drawn analytically instead
    const L = Math.pow(10, -0.4 * V) * 3.0;              // linear flux, V0 anchor
    const [cr, cg, cb] = kelvinToRGB(K);
    const rank = Math.min(1, Math.max(0, (5.5 - V) / 7.0));
    const fx = ra / 360 * W, fy = (dec + 90) / 180 * H;
    /* longitude compression near the poles → widen the splat in x */
    const cosD = Math.max(0.03, Math.cos(dec * D2R));
    const sx = 0.85 / cosD, sy = 0.85;
    const rx = Math.min(48, Math.ceil(sx * 3)), ry = 3;
    const x0 = Math.round(fx), y0 = Math.round(fy);
    /* normalized gaussian splat — total flux independent of position */
    let wsum = 0;
    for (let dy = -ry; dy <= ry; dy++)
      for (let dx = -rx; dx <= rx; dx++){
        const gx = (x0 + dx - fx) / sx, gy = (y0 + dy - fy) / sy;
        wsum += Math.exp(-0.5 * (gx * gx + gy * gy));
      }
    const inv = 1 / Math.max(wsum, 1e-6);
    for (let dy = -ry; dy <= ry; dy++){
      const py = y0 + dy;
      if (py < 0 || py >= H) continue;
      for (let dx = -rx; dx <= rx; dx++){
        const px = ((x0 + dx) % W + W) % W;              // ra wraps
        const gx = (x0 + dx - fx) / sx, gy = (py - fy) / sy;
        const w = Math.exp(-0.5 * (gx * gx + gy * gy)) * inv;
        if (w < 1e-4) continue;
        const idx = (py * W + px) * 4;
        const f = L * w * 5.0;
        acc[idx]     += cr * f;
        acc[idx + 1] += cg * f;
        acc[idx + 2] += cb * f;
        if (w * wsum > 0.25 && rank > acc[idx + 3]) acc[idx + 3] = rank;
      }
    }
  }
  /* to half float (linear-filterable everywhere, half the VRAM) */
  const half = new Uint16Array(W * H * 4);
  for (let i = 0; i < acc.length; i++) half[i] = THREE.DataUtils.toHalfFloat(acc[i]);
  const tex = new THREE.DataTexture(half, W, H, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;                      // ra is periodic
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
