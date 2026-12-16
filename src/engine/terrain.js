/* ══════════════════════════════════════════════════════════════════════
   TERRAIN — seeded procedural island generator (island / atoll /
   archipelago), rebuildable at runtime.  CPU heightfield → mesh +
   lookup texture (used by the water shader for shoreline + shoaling).
   Wave-derived caustics and aerial fog in the material.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { TERRAIN_SIZE, TERRAIN_RES, CASC_L, SHORE_SIZE, ISL } from './config.js';
import { step } from './gfx.js';
import { SKY_U, SUN, mix2 } from './sky.js';
import { GL_HEAD, GL_SKY, GL_NOISE } from './shaders/chunks.js';
import { irradRT, specRT, IBL_GAIN } from './app/ibl.js';

/* ── seeded hash / noise ─────────────────────────────────────────────── */
let SEED = 1337;
function h2i(x, y){
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(SEED, 951274213);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vn(x, y){
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return h2i(xi, yi) * (1 - u) * (1 - v) + h2i(xi + 1, yi) * u * (1 - v)
       + h2i(xi, yi + 1) * (1 - u) * v   + h2i(xi + 1, yi + 1) * u * v;
}
function fbmJs(x, y, oct){
  let s = 0, a = 0.5, f = 1;
  for (let i = 0; i < oct; i++){ s += a * (vn(x * f, y * f) * 2 - 1); f *= 2.03; a *= 0.5; }
  return s;
}
function sstep(a, b, x){ const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
/* deterministic per-seed random stream (mulberry32) */
function rng(seed){
  let t = seed >>> 0;
  return () => {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── height functions per island type ────────────────────────────────── */
function makeHeightFn(){
  SEED = ISL.seed | 0;
  const R = rng(SEED);
  const S = ISL.size, H = ISL.height, RGH = ISL.rough;

  /* domain warp: irregular, seed-dependent coastline */
  const wAng = R() * Math.PI * 2, wAmp = 55 * RGH, wFrq = 0.004 + R() * 0.003;
  const warp = (x, z) => {
    const wx = fbmJs(x * wFrq + 7.3, z * wFrq - 3.1, 3) * wAmp;
    const wz = fbmJs(x * wFrq - 11.7, z * wFrq + 5.9, 3) * wAmp;
    return [x + wx * Math.cos(wAng) - wz * Math.sin(wAng),
            z + wx * Math.sin(wAng) + wz * Math.cos(wAng)];
  };
  /* shared deep-sea floor */
  const seafloor = d =>
    -4.0 - sstep(230 * S, 560 * S, d) * 8.5 - sstep(520 * S, 1010 * S, d) * 64.0;

  if (ISL.type === 'tropical'){
    /* ── Tropical coral cay ──────────────────────────────────────────────
       Low, flat island sitting on a broad shallow reef shelf — the classic
       turquoise-lagoon look from the reference.  Deep open ocean drops off
       sharply past shelfR; inside that the seabed is a few metres of bright
       sand/reef, rising to a white-sand cay ringed by pale reef-limestone
       and capped with a lush green canopy. */
    const shelfR = (470 + R() * 130) * S;   // broad reef shelf radius (m)
    const cayR   = (165 + R() * 45) * S;    // white-sand cay radius
    const cayH   = (3.6 + R() * 2.2) * H;   // low relief — a cay stays flat
    const reefT  = (55 + R() * 30) * S;     // pale limestone rim width
    return (x0, z0) => {
      const [x, z] = warp(x0, z0);
      const d = Math.hypot(x, z);
      let h = seafloor(d);
      /* broad shallow reef shelf: turquoise shallows inside, deep blue out. */
      const shelf = 1 - sstep(shelfR * 0.90, shelfR, d);
      const shelfDepth = -2.2 - 1.5 * fbmJs(x * 0.008, z * 0.008, 3);
      h = h * (1 - shelf) + shelf * shelfDepth;
      /* ring of pale reef-limestone right around the cay (breaks surface). */
      const rim = Math.exp(-Math.pow((d - cayR * 1.10) / reefT, 2.0));
      h += rim * (0.55 + 1.3 * fbmJs(x * 0.02, z * 0.02, 3));
      /* central low sand cay with dune undulation + a soft vegetated dome so
         the canopy reads as dense green rather than a hard flat top. */
      const cay = Math.exp(-Math.pow(d / cayR, 2.6));
      h += cay * (cayH + fbmJs(x * 0.02, z * 0.02, 4) * 1.0);
      /* fine grain */
      h += fbmJs(x * 0.09, z * 0.09, 3) * 0.25;
      return h;
    };
  }

  if (ISL.type === 'atoll'){
    /* ring reef around a shallow lagoon, with motu (sand islets) on the rim */
    const rimR   = (330 + R() * 80) * S;          // ring radius
    const rimW   = (55 + R() * 25) * S;           // ring width
    const nMotu  = 3 + Math.floor(R() * 4 * Math.min(ISL.reef, 1.5));
    const motu   = [];
    for (let i = 0; i < nMotu; i++){
      const a = R() * Math.PI * 2;
      motu.push({ a, spread: 0.25 + R() * 0.55, h: (2.2 + R() * 2.8) * H });
    }
    return (x0, z0) => {
      const [x, z] = warp(x0, z0);
      const d = Math.hypot(x, z);
      const ang = Math.atan2(z, x);
      let h = seafloor(d);
      /* lagoon: flat shallow bowl inside the ring */
      const inside = 1 - sstep(rimR - rimW, rimR, d);
      h = h * (1 - inside) + inside * (-ISL.lagoon - fbmJs(x * 0.01, z * 0.01, 3) * 1.5);
      /* reef ring: rises to just below/above sea level */
      const ring = Math.exp(-Math.pow((d - rimR) / (rimW * 0.55), 2.0));
      const ringNoise = 0.5 + 0.5 * fbmJs(Math.cos(ang) * 4 + 9, Math.sin(ang) * 4 - 6, 3);
      h += ring * (ISL.lagoon + 0.4 + ringNoise * 1.6) * Math.min(ISL.reef, 1.5);
      /* motu: sandy islets on the rim */
      for (const m of motu){
        let da = Math.abs(ang - m.a); da = Math.min(da, Math.PI * 2 - da);
        const along = Math.exp(-Math.pow(da / m.spread, 2.0));
        h += ring * along * m.h * (0.7 + 0.6 * fbmJs(x * 0.02, z * 0.02, 3));
      }
      /* fine grain */
      h += fbmJs(x * 0.09, z * 0.09, 3) * 0.30 * H;
      return h;
    };
  }

  if (ISL.type === 'archipelago'){
    /* 3–6 scattered volcanic islets */
    const n = 3 + Math.floor(R() * 4);
    const isles = [];
    for (let i = 0; i < n; i++){
      const a = R() * Math.PI * 2, rr = (120 + R() * 380) * S;
      isles.push({
        x: Math.cos(a) * rr, z: Math.sin(a) * rr,
        r: (60 + R() * 130) * S, h: (18 + R() * 42) * H
      });
    }
    return (x0, z0) => {
      const [x, z] = warp(x0, z0);
      const d = Math.hypot(x, z);
      let h = seafloor(d);
      for (const il of isles){
        const dd = Math.hypot(x - il.x, z - il.z);
        h += Math.exp(-Math.pow(dd / il.r, 2.3)) * il.h;
        h += fbmJs((x - il.x) * 0.004, (z - il.z) * 0.004, 4) * il.h * 0.4
           * Math.exp(-Math.pow(dd / (il.r * 1.3), 3.0));
      }
      h += fbmJs(x * 0.02, z * 0.02, 4) * 1.5 * H;
      h += fbmJs(x * 0.09, z * 0.09, 3) * 0.34 * H;
      return h;
    };
  }

  /* default: single volcanic island with fringing reef */
  const coneR = (160 + R() * 80) * S, coneH = (36 + R() * 22) * H;
  const reefR = (380 + R() * 90) * S;
  return (x0, z0) => {
    const [x, z] = warp(x0, z0);
    const d = Math.hypot(x, z);
    let h = seafloor(d);
    h += Math.exp(-Math.pow(d / coneR, 2.4)) * coneH;                                  // main cone
    h += fbmJs(x * 0.0035, z * 0.0035, 5) * 23.0 * H * Math.exp(-Math.pow(d / (coneR * 1.28), 3.0)); // ridges
    h += Math.exp(-Math.pow((d - reefR) / (92 * S), 2.0))
       * (4.2 + fbmJs(x * 0.006, z * 0.006, 3) * 3.6) * Math.min(ISL.reef, 1.5);       // fringing reef
    h += fbmJs(x * 0.02, z * 0.02, 4) * 1.5 * H;                                       // dunes
    h += fbmJs(x * 0.09, z * 0.09, 3) * 0.34 * H;                                      // grain
    return h;
  };
}

/* ── heightfield + GPU resources (allocated once, refilled on rebuild) ─ */
step('generating island…', 0.10);
const TR = TERRAIN_RES;
const heights = new Float32Array((TR + 1) * (TR + 1));
const terrainTexData = new Uint16Array((TR + 1) * (TR + 1) * 4);
/* Updated on every rebuild from the outermost shallow-water sample. */
let safeBoatRadius = 650;

export const terrainTex = new THREE.DataTexture(terrainTexData, TR + 1, TR + 1, THREE.RGBAFormat, THREE.HalfFloatType);
terrainTex.minFilter = terrainTex.magFilter = THREE.LinearFilter;
terrainTex.wrapS = terrainTex.wrapT = THREE.ClampToEdgeWrapping;

const terrainGeo = new THREE.BufferGeometry();
{
  const nv = (TR + 1) * (TR + 1);
  terrainGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
  terrainGeo.setAttribute('normal',   new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
  const idx = new Uint32Array(TR * TR * 6);
  let p = 0;
  for (let j = 0; j < TR; j++) for (let i = 0; i < TR; i++){
    const a = j * (TR + 1) + i, b = a + 1, c = a + (TR + 1), d = c + 1;
    idx[p++] = a; idx[p++] = c; idx[p++] = b;
    idx[p++] = b; idx[p++] = c; idx[p++] = d;
  }
  terrainGeo.setIndex(new THREE.BufferAttribute(idx, 1));
}

function sampleH(i, j){
  i = Math.min(TR, Math.max(0, i)); j = Math.min(TR, Math.max(0, j));
  return heights[j * (TR + 1) + i];
}

/* CPU queries used by camera/boat safety.  They read the exact same
   heightfield that was uploaded to the water and terrain shaders. */
export function terrainHeightAt(x, z){
  const half = TERRAIN_SIZE*0.5;
  const gx = (x + half)/TERRAIN_SIZE*TR;
  const gz = (z + half)/TERRAIN_SIZE*TR;
  if (gx < 0 || gx > TR || gz < 0 || gz > TR) return -400;
  const x0 = Math.floor(gx), z0 = Math.floor(gz);
  const x1 = Math.min(TR, x0 + 1), z1 = Math.min(TR, z0 + 1);
  const tx = gx - x0, tz = gz - z0;
  const a = sampleH(x0, z0)*(1 - tx) + sampleH(x1, z0)*tx;
  const b = sampleH(x0, z1)*(1 - tx) + sampleH(x1, z1)*tx;
  return a*(1 - tz) + b*tz;
}
export function terrainSafeBoatRadius(){ return safeBoatRadius; }

/* full rebuild: heightfield → lookup texture + mesh positions/normals */
/* rebuildTerrain runs before terrainMat is declared on the first (module-level)
   call, so the palette switch is guarded by a ready flag and set directly once
   the material exists below. */
/* The three passes are ~0.4 s of pure JS together, which would freeze the
   preloader mid-island.  Each pass is sliced by rows and yields to the
   browser between slices so the boot bar/waves keep painting (rAF in a
   visible tab — guarantees a paint; a timer when hidden, where rAF does not
   fire — plus a backstop so a stalled rAF can never hang the boot).  The
   GPU-visible flags are only set once every pass is complete, so no frame
   ever sees a half-updated island. */
const yieldUI = () => new Promise(resolve => {
  let done = false;
  const go = () => { if (!done){ done = true; resolve(); } };
  if (document.hidden){ setTimeout(go, 0); return; }
  requestAnimationFrame(go);
  setTimeout(go, 200);
});
const CHUNK_ROWS = 40;                    // ~20 ms of heightfield work per slice
const PROGRESS = { h0: 0.10, h1: 0.34, t1: 0.40, m1: 0.46 };  // preloader bands

let terrainMatReady = false;
export async function rebuildTerrain(){
  if (terrainMatReady)
    terrainMat.uniforms.uTropic.value = ISL.type === 'tropical' ? 1.0 : 0.0;
  const terrainH = makeHeightFn();
  const stepW = TERRAIN_SIZE / TR, half = TERRAIN_SIZE * 0.5;
  const rows = TR + 1;
  let outerShallow = 0;
  for (let j0 = 0; j0 < rows; j0 += CHUNK_ROWS){
    const j1 = Math.min(rows, j0 + CHUNK_ROWS);
    for (let j = j0; j < j1; j++){
      const z = -half + j * stepW;
      for (let i = 0; i <= TR; i++){
        const x = -half + i * stepW;
        const h = terrainH(x, z);
        heights[j * (TR + 1) + i] = h;
        /* Include the surf/reef shallows, not only dry land.  A 140 m sea
           room keeps the 15.5 m yacht and its Kelvin wake off the beach. */
        if (h > -2.5) outerShallow = Math.max(outerShallow, Math.hypot(x, z));
      }
    }
    step('generating island…', PROGRESS.h0 + (PROGRESS.h1 - PROGRESS.h0) * (j1 / rows));
    await yieldUI();
  }
  safeBoatRadius = Math.max(650, outerShallow + 140);
  for (let j0 = 0; j0 < rows; j0 += CHUNK_ROWS){
    const j1 = Math.min(rows, j0 + CHUNK_ROWS);
    for (let j = j0; j < j1; j++) for (let i = 0; i <= TR; i++){
      const o = (j * (TR + 1) + i) * 4;
      const v = THREE.DataUtils.toHalfFloat(heights[j * (TR + 1) + i]);
      terrainTexData[o] = v; terrainTexData[o + 1] = v; terrainTexData[o + 2] = v;
      terrainTexData[o + 3] = THREE.DataUtils.toHalfFloat(1.0);
    }
    step('generating island…', PROGRESS.h1 + (PROGRESS.t1 - PROGRESS.h1) * (j1 / rows));
    await yieldUI();
  }

  const pos = terrainGeo.getAttribute('position');
  const nor = terrainGeo.getAttribute('normal');
  for (let j0 = 0; j0 < rows; j0 += CHUNK_ROWS){
    const j1 = Math.min(rows, j0 + CHUNK_ROWS);
    for (let j = j0; j < j1; j++){
      for (let i = 0; i <= TR; i++){
        const o = (j * (TR + 1) + i) * 3, arrP = pos.array, arrN = nor.array;
        arrP[o] = -half + i * stepW; arrP[o + 1] = heights[j * (TR + 1) + i]; arrP[o + 2] = -half + j * stepW;
        const hl = sampleH(i - 1, j), hr = sampleH(i + 1, j), hd = sampleH(i, j - 1), hu = sampleH(i, j + 1);
        const nx = (hl - hr), ny = 2.0 * stepW, nz = (hd - hu);
        const inv = 1.0 / Math.hypot(nx, ny, nz);
        arrN[o] = nx * inv; arrN[o + 1] = ny * inv; arrN[o + 2] = nz * inv;
      }
    }
    step('generating island…', PROGRESS.t1 + (PROGRESS.m1 - PROGRESS.t1) * (j1 / rows));
    await yieldUI();
  }
  /* one atomic publish: texture + mesh swap together */
  terrainTex.needsUpdate = true;
  pos.needsUpdate = true; nor.needsUpdate = true;
  terrainGeo.computeBoundingSphere();
}
await rebuildTerrain();

/* ── material (unchanged shading: sand/rock/grass, caustics, fog) ────── */
export const terrainMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3, side: THREE.FrontSide,
  uniforms: mix2(SKY_U, {
    uCamPos:{ value: new THREE.Vector3() },
    uSunColor:{ value: SUN.color },
    uDeriv1:{ value: null }, uDeriv2:{ value: null },
    uL1:{ value: CASC_L[1] }, uL2:{ value: CASC_L[2] },
    uCaustics:{ value: 1.0 }, uTime:{ value: 0 },
    /* tropical palette switch (set at rebuild from ISL.type) */
    uTropic:{ value: 1.0 },
    /* persistent shore swash memory (G13) — wet sand that dries over time.
       Sampled in the VERTEX shader (terrain fragment keeps 9 of 16 units). */
    uShore:{ value: null },
    uShoreSize:{ value: SHORE_SIZE },
    /* IBL (app/ibl.js): normal-dependent sky irradiance + env reflection */
    uIrrad:{ value: irradRT.texture }, uIrradSpec:{ value: specRT.texture },
    uIrradK:{ value: IBL_GAIN }
  }),
  vertexShader: `${GL_HEAD}
in vec3 position; in vec3 normal;
uniform mat4 modelViewMatrix, projectionMatrix, modelMatrix;
uniform sampler2D uShore;           // island-fixed swash memory (G13)
uniform float uShoreSize;
out vec3 vW; out vec3 vN; out float vShoreWet;
void main(){
  vW = (modelMatrix*vec4(position,1.0)).xyz;
  vN = normalize(mat3(modelMatrix)*normal);
  /* slow channel (G) = recently covered → wet sand, drying over ~30 s */
  vec2 suv = vW.xz/uShoreSize + 0.5;
  vShoreWet = textureLod(uShore, suv, 0.0).g;
  gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);
}`,
  fragmentShader: `${GL_HEAD}${GL_SKY}${GL_NOISE}
in vec3 vW; in vec3 vN; in float vShoreWet;
uniform vec3  uCamPos, uSunColor, uIrradK;
uniform sampler2D uDeriv1, uDeriv2;
uniform samplerCube uIrrad, uIrradSpec;
uniform float uL1, uL2, uCaustics, uTime, uTropic;
layout(location=0) out vec4 oC;

vec2 slopeAt(vec2 p){
  return texture(uDeriv1, p/uL1).xy + texture(uDeriv2, p/uL2).xy;
}
// caustics = inverse Jacobian of the refracted-ray mapping through the FFT surface
float causticTerm(vec3 wp, float ior){
  float depth = max(-wp.y, 0.0);
  vec3  sd = uSunDir;
  vec2  p  = wp.xz + sd.xz/max(sd.y, 0.18)*depth*ior;
  float e  = 0.4;
  vec2 s0 = slopeAt(p);
  vec2 sx = slopeAt(p + vec2(e, 0.0));
  vec2 sz = slopeAt(p + vec2(0.0, e));
  float axx = (sx.x - s0.x)/e, azz = (sz.y - s0.y)/e;
  float axz = (sz.x - s0.x)/e, azx = (sx.y - s0.y)/e;
  float d = min(depth, 26.0)*0.25*ior;
  float J = (1.0 + d*axx)*(1.0 + d*azz) - d*d*axz*azx;
  return 1.0/max(abs(J), 0.05);
}
/* chromatic caustics: water's IOR varies with wavelength (n_red≈1.331,
   n_blue≈1.340), so each channel focuses at a slightly different spot —
   real caustic cells carry a red/blue fringe on opposite edges */
vec3 causticRGB(vec3 wp){
  /* Relative IOR spread across the visible band. The comment above quotes
     the real figures (n_red 1.331, n_blue 1.340), which is a RELATIVE
     spread of (1.340-1.331)/1.3355 = 0.0067 — so ±0.0034 about the mean.

     This shipped as ±0.035: a factor of 10.4 too wide. The three channels
     then focused at completely unrelated points instead of fringing the
     same cell, turning the seabed into red/green/blue mush rather than
     caustic cells with a faint chromatic edge (user-reported).

     Kept slightly above the strict physical value because a single
     refraction through one surface under-represents the real dispersion
     accumulated over a deep water column, but now the same order of
     magnitude rather than ten times it. */
  const float disp = 0.006;
  float r = causticTerm(wp, 1.0 - disp);
  float g = causticTerm(wp, 1.0);
  float b = causticTerm(wp, 1.0 + disp);
  return vec3(pow(smoothstep(0.85, 2.5, r), 1.35),
              pow(smoothstep(0.85, 2.5, g), 1.35),
              pow(smoothstep(0.85, 2.5, b), 1.35));
}

void main(){
  vec3 N = normalize(vN);
  float dn = fbm(vW.xz*0.55, 4) - fbm(vW.xz*0.55 + vec2(0.7), 4);
  N = normalize(N + vec3(dn, 0.0, -dn)*0.28);

  float slope = 1.0 - sat(N.y);
  /* static waterline wetness + the persistent swash memory (G13): the sand
     stays dark where the receding wave just covered it, then dries. */
  float wet   = max(1.0 - smoothstep(-0.4, 2.2, vW.y), vShoreWet);
  /* rain wets the whole island (app/weather.js groundWet via SKY_U): a wet
     porous surface darkens because water fills the air gaps between grains
     and the refractive-index step falls (Twomey, Bohren & Mergenthaler
     1986: wet sand albedo ≈ 0.5–0.6 of dry).  Rock and grass darken less. */
  wet = max(wet, uRainWet*0.85);

  vec3 alb;
  if (uTropic > 0.5){
    /* ── Tropical palette (reference: white-sand cay, pale reef-limestone,
       lush green canopy, turquoise lagoon).  Sand is near-white warm coral
       sand; the rim rock is bright limestone (not dark volcanic grey); the
       canopy is a saturated green with palm-shadow mottling. */
    vec3 sand     = vec3(0.94, 0.90, 0.80)*(0.90 + 0.16*fbm(vW.xz*0.10, 4));
    vec3 wetSand  = vec3(0.78, 0.70, 0.58);
    /* pale limestone boulders that ring the cay / fringing reef */
    vec3 rock     = vec3(0.90, 0.89, 0.86)*(0.66 + 0.42*fbm(vW.xz*0.06, 4));
    /* dense tropical canopy: dark base + bright sunlit crowns + palm fronds */
    vec3 canopy   = vec3(0.16, 0.34, 0.13)*(0.70 + 0.55*fbm(vW.xz*0.09, 3));
    vec3 palm     = vec3(0.24, 0.44, 0.18);
    /* vegetation lives on the low cay's gentle slopes, not only at altitude */
    float vegMask = smoothstep(1.4, 4.0, vW.y)*(1.0 - smoothstep(0.34, 0.62, slope));
    /* palm-shadow mottling: bright frond highlights amid the dark canopy */
    float frond   = fbm(vW.xz*0.35 + vec2(3.1, -1.7), 3)*0.5 + 0.5;
    vec3 veg = mix(canopy, palm, smoothstep(0.55, 0.85, frond));
    /* rocky limestone shows on the steeper rim and just above the waterline;
       the cay interior stays vegetated — do not let the generic rock mask
       swallow the canopy. */
    float rockMask = smoothstep(0.40, 0.62, slope)*(1.0 - vegMask*0.6);
    alb = mix(sand, wetSand, wet*0.72);
    alb = mix(alb, rock,  rockMask);
    alb = mix(alb, veg,   vegMask*(1.0 - rockMask));
    /* subtle warm dune hue on the open sand */
    alb += vec3(0.02, 0.012, -0.01)*fbm(vW.xz*0.05, 3);
  } else {
    vec3 sand    = vec3(0.78, 0.70, 0.55)*(0.85 + 0.30*fbm(vW.xz*0.11, 4));
    vec3 wetSand = vec3(0.40, 0.35, 0.28);
    vec3 rock    = vec3(0.30, 0.29, 0.28)*(0.7 + 0.6*fbm(vW.xz*0.06, 4));
    vec3 grass   = vec3(0.20, 0.27, 0.14)*(0.7 + 0.6*fbm(vW.xz*0.09, 3));

    alb = mix(sand, wetSand, wet*0.75);
    alb = mix(alb, rock,  smoothstep(0.22, 0.52, slope));
    alb = mix(alb, grass, smoothstep(9.0, 17.0, vW.y)*(1.0 - smoothstep(0.30, 0.62, slope)));
  }

  vec3 sunL   = uSunColor*cloudShadow(vW.xz, uCamPos.xz);
  float ndl   = sat(dot(N, uSunDir));
  /* ambient = true hemisphere integral of the live sky (IBL cube) —
     normal-dependent, includes the sea bounce for downward normals */
  vec3  amb   = texture(uIrrad, N).rgb * uIrradK;
  vec3  col   = alb*(sunL*ndl + amb);

  /* ── swash mirror: the receding wave leaves a millimetre film of water
     on the flat sand just above the waterline that reflects the sky like
     glass — the thing that makes beach shots photographic. The film
     breathes with a slow surf-timed cycle and only lives on gentle
     slopes in the 0..0.9 m band. */
  if (vW.y > -0.15 && vW.y < 0.95 && N.y > 0.93){
    float band = smoothstep(0.95, 0.45, vW.y)*smoothstep(-0.15, 0.05, vW.y);
    float cycle = 0.5 + 0.5*sin(uTime*0.62 + fbm(vW.xz*0.05, 2)*4.0);
    /* the glassy swash film only lives on recently-wet sand (G13): it is
       strongest right after the wave recedes and dries out with the buffer */
    float film = band*smoothstep(0.93, 0.985, N.y)*cycle*(0.30 + 0.70*vShoreWet);
    if (film > 0.01){
      vec3 V2 = normalize(uCamPos - vW);
      vec3 R2 = reflect(-V2, N);
      R2.y = abs(R2.y);
      float fr = 0.02 + 0.98*pow(1.0 - sat(dot(N, V2)), 5.0);
      vec3 skyRef = texture(uIrradSpec, R2).rgb;       // IBL env reflection
      col = mix(col, skyRef, film*sat(fr*3.5)*0.85);
      /* sharp sun glint on the film */
      vec3 H2 = normalize(uSunDir + V2);
      col += sunL*pow(sat(dot(N, H2)), 220.0)*film*1.6;
    }
  }

  if (vW.y < 0.0){
    float depth = -vW.y;
    vec3 shape = causticRGB(vW)*(uCaustics > 0.5 ? 1.0 : 0.0);
    float atten = exp(-depth*0.055)*sat(uSunDir.y*3.0);
    col += alb*sunL*shape*atten*2.4;
    col *= mix(1.0, 0.55, sat(depth/45.0));   // ambient occlusion with depth
  }

  vec3 v = vW - uCamPos;
  float dist = length(v);
  /* Aerial perspective: spectral transmittance from the shared sky
     extinction, so the island dissolves into warm haze at sunset and
     blue-grey haze at noon instead of a flat grey veil. */
  vec3 skyH = skyRough(normalize(v), 0.10);
  vec3 T = aerialT(normalize(v), dist);
  col = col*T + skyH*(vec3(1.0) - T)*step(0.0, vW.y + 0.5);
  oC = vec4(min(col, vec3(900.0)), 1.0);
}`
});
/* material now exists: apply the island-type palette (the module-level
   rebuildTerrain() above ran before this declaration, so it couldn't set it) */
terrainMatReady = true;
terrainMat.uniforms.uTropic.value = ISL.type === 'tropical' ? 1.0 : 0.0;
export const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
