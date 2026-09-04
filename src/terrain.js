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
step('generating island…');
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
export function rebuildTerrain(){
  const terrainH = makeHeightFn();
  const stepW = TERRAIN_SIZE / TR, half = TERRAIN_SIZE * 0.5;
  let outerShallow = 0;
  for (let j = 0; j <= TR; j++){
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
  safeBoatRadius = Math.max(650, outerShallow + 140);
  for (let j = 0; j <= TR; j++) for (let i = 0; i <= TR; i++){
    const o = (j * (TR + 1) + i) * 4;
    const v = THREE.DataUtils.toHalfFloat(heights[j * (TR + 1) + i]);
    terrainTexData[o] = v; terrainTexData[o + 1] = v; terrainTexData[o + 2] = v;
    terrainTexData[o + 3] = THREE.DataUtils.toHalfFloat(1.0);
  }
  terrainTex.needsUpdate = true;

  const pos = terrainGeo.getAttribute('position');
  const nor = terrainGeo.getAttribute('normal');
  for (let j = 0; j <= TR; j++){
    for (let i = 0; i <= TR; i++){
      const o = (j * (TR + 1) + i) * 3, arrP = pos.array, arrN = nor.array;
      arrP[o] = -half + i * stepW; arrP[o + 1] = heights[j * (TR + 1) + i]; arrP[o + 2] = -half + j * stepW;
      const hl = sampleH(i - 1, j), hr = sampleH(i + 1, j), hd = sampleH(i, j - 1), hu = sampleH(i, j + 1);
      const nx = (hl - hr), ny = 2.0 * stepW, nz = (hd - hu);
      const inv = 1.0 / Math.hypot(nx, ny, nz);
      arrN[o] = nx * inv; arrN[o + 1] = ny * inv; arrN[o + 2] = nz * inv;
    }
  }
  pos.needsUpdate = true; nor.needsUpdate = true;
  terrainGeo.computeBoundingSphere();
}
rebuildTerrain();

/* ── material (unchanged shading: sand/rock/grass, caustics, fog) ────── */
export const terrainMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3, side: THREE.FrontSide,
  uniforms: mix2(SKY_U, {
    uCamPos:{ value: new THREE.Vector3() },
    uSunColor:{ value: SUN.color },
    uDeriv1:{ value: null }, uDeriv2:{ value: null },
    uL1:{ value: CASC_L[1] }, uL2:{ value: CASC_L[2] },
    uCaustics:{ value: 1.0 }, uTime:{ value: 0 },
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
uniform mat4 modelViewMatrix, projectionMatrix, modelMatrix, viewMatrix;
uniform sampler2D uShore;           // island-fixed swash memory (G13)
uniform float uShoreSize, uTime;
out vec3 vW; out vec3 vN; out float vShoreWet;
void main(){
  vec3 wpos = (modelMatrix*vec4(position,1.0)).xyz;
  /* Wind-driven foliage sway: island jungle canopy sways subtly with wind dynamics */
  if (wpos.y > 2.0 && normal.y > 0.25){
    float hFac = clamp((wpos.y - 2.0) * 0.06, 0.0, 1.0);
    float sway = sin(uTime*2.2 + wpos.x*0.12 + wpos.z*0.18)*0.20 + cos(uTime*1.6 + wpos.z*0.22)*0.14;
    wpos.x += sway * hFac;
    wpos.z += sway * 0.75 * hFac;
  }
  vW = wpos;
  vN = normalize(mat3(modelMatrix)*normal);
  /* slow channel (G) = recently covered → wet sand, drying over ~30 s */
  vec2 suv = vW.xz/uShoreSize + 0.5;
  vShoreWet = textureLod(uShore, suv, 0.0).g;
  gl_Position = projectionMatrix*viewMatrix*vec4(vW,1.0);
}`,
  fragmentShader: `${GL_HEAD}${GL_SKY}${GL_NOISE}
in vec3 vW; in vec3 vN; in float vShoreWet;
uniform vec3  uCamPos, uSunColor, uIrradK;
uniform sampler2D uDeriv1, uDeriv2;
uniform samplerCube uIrrad, uIrradSpec;
uniform float uL1, uL2, uCaustics, uTime;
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
  const float disp = 0.035;
  float r = causticTerm(wp, 1.0 - disp);
  float g = causticTerm(wp, 1.0);
  float b = causticTerm(wp, 1.0 + disp);
  return vec3(pow(smoothstep(0.85, 2.5, r), 1.35),
              pow(smoothstep(0.85, 2.5, g), 1.35),
              pow(smoothstep(0.85, 2.5, b), 1.35));
}

void main(){
  vec3 geomN = normalize(vN);

  /* Triplanar procedural normal perturbation: creates sharp rocky cliff relief,
     sand ripples, and vegetation micro-textures instead of flat shaded slopes */
  vec3 wAbsN = pow(abs(geomN), vec3(4.0));
  vec3 triW = wAbsN / (wAbsN.x + wAbsN.y + wAbsN.z);

  float nXY1 = fbm(vW.xy*0.28, 4), nXY2 = fbm(vW.xy*0.75 + vec2(1.7, 3.2), 3);
  vec3 normXY = vec3(nXY1 - nXY2, 0.5, nXY2 - nXY1);

  float nZY1 = fbm(vW.zy*0.28, 4), nZY2 = fbm(vW.zy*0.75 + vec2(2.4, 0.9), 3);
  vec3 normZY = vec3(0.5, nZY1 - nZY2, nZY2 - nZY1);

  float nXZ1 = fbm(vW.xz*0.22, 4), nXZ2 = fbm(vW.xz*0.65 + vec2(0.3, 1.1), 3);
  vec3 normXZ = vec3(nXZ1 - nXZ2, 0.8, nXZ2 - nXZ1);

  vec3 triBump = normalize(normZY*triW.x + normXZ*triW.y + normXY*triW.z);
  vec3 N = normalize(geomN + triBump*0.45);

  float slope = 1.0 - sat(geomN.y);
  /* static waterline wetness + persistent swash memory (G13) */
  float wet   = max(1.0 - smoothstep(-0.4, 2.2, vW.y), vShoreWet);

  vec3 sand       = vec3(0.78, 0.70, 0.55)*(0.85 + 0.30*fbm(vW.xz*0.11, 4));
  vec3 wetSand    = vec3(0.38, 0.32, 0.25);
  vec3 basaltRock = vec3(0.22, 0.22, 0.24)*(0.6 + 0.8*fbm(vW.xz*0.08, 5));
  vec3 palmJungle = mix(vec3(0.08, 0.28, 0.06), vec3(0.18, 0.42, 0.10), fbm(vW.xz*0.15, 4));
  vec3 alpineGrass= mix(vec3(0.20, 0.32, 0.12), vec3(0.32, 0.44, 0.16), fbm(vW.xz*0.08, 3));
  vec3 grass      = mix(palmJungle, alpineGrass, smoothstep(12.0, 35.0, vW.y));

  vec3 alb = mix(sand, wetSand, wet*0.75);
  float rockWeight = smoothstep(0.20, 0.48, slope);
  float grassWeight = smoothstep(2.0, 12.0, vW.y)*(1.0 - smoothstep(0.28, 0.58, slope));
  alb = mix(alb, basaltRock, rockWeight);
  alb = mix(alb, grass, grassWeight);

  /* Mountain peak snow caps */
  float snowWeight = smoothstep(26.0, 46.0, vW.y + fbm(vW.xz*0.06, 3)*5.0) * smoothstep(0.35, 0.90, N.y);
  vec3 snowColor = vec3(0.95, 0.97, 1.0) * (0.9 + 0.1*fbm(vW.xz*0.2, 3));
  alb = mix(alb, snowColor, snowWeight);

  vec3 sunL   = uSunColor*cloudShadow(vW.xz, uCamPos.xz);
  float ndl   = sat(dot(N, uSunDir));
  vec3  amb   = texture(uIrrad, N).rgb * uIrradK;
  vec3  col   = alb*(sunL*ndl + amb);

  /* Subsurface Foliage Scattering: leaves glow translucent emerald green when backlit by the sun */
  float backLitLeaf = sat(dot(-N, uSunDir));
  vec3 leafSSS = vec3(0.18, 0.48, 0.08) * backLitLeaf * grassWeight * sunL;
  col += leafSSS * 0.45;

  /* Volcanic rock specular sheen on steep cliffs */
  vec3 V = normalize(uCamPos - vW);
  vec3 H = normalize(uSunDir + V);
  col += sunL * pow(sat(dot(N, H)), 48.0) * rockWeight * 0.18 * vec3(0.72, 0.75, 0.80);

  /* Swash mirror film: the receding wave leaves a millimetre film of water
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
    /* Shallow Seabed & Coral Reef Shading: sand ripples + coral/algae patches on shallow reefs */
    float sandRipple = sin(dot(vW.xz, vec2(1.2, 0.9)) + fbm(vW.xz*0.18, 3)*4.5)*0.5 + 0.5;
    vec3 shallowSand = sand * (0.82 + 0.35*sandRipple);
    float reefMask = smoothstep(-8.0, -1.2, vW.y) * fbm(vW.xz*0.12 + vec2(3.1, -1.7), 4);
    vec3 coralColor = mix(vec3(0.10, 0.44, 0.30), vec3(0.52, 0.26, 0.20), fbm(vW.xz*0.22, 2));
    vec3 seaFloorAlb = mix(shallowSand, coralColor, sat(reefMask*1.3) * (0.35 + 0.65*rockWeight));

    /* Apply enriched sea floor albedo underwater */
    col = seaFloorAlb*(sunL*ndl + amb);

    vec3 shape = causticRGB(vW)*(uCaustics > 0.5 ? 1.0 : 0.0);
    float atten = exp(-depth*0.055)*sat(uSunDir.y*3.0);
    col += seaFloorAlb*sunL*shape*atten*2.4;

    /* Spectral water depth attenuation: red absorbed fastest, blue penetrates deep */
    vec3 depthAbsorb = exp(-depth * vec3(0.08, 0.025, 0.012));
    col *= depthAbsorb;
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
export const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
