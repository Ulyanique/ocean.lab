/* ══════════════════════════════════════════════════════════════════════
   INTERACTIVE RIPPLES — 2-D damped wave equation on a camera-following
   GPU grid.  Rain drops and user splashes inject impulses; the field is
   added to the FFT displacement and its gradient perturbs the normal.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { RIP_N, RIP_SIZE, P } from '../config.js';
import { makePass, renderer, COLOR_RT_TYPE } from '../gfx.js';
import { GL_HEAD } from '../shaders/chunks.js';
import { random } from '../app/random.js';
import { WX } from '../app/weather.js';

/* rg = (height, velocity) — half-float, linear, clamped */
function ripRT(){
  const rt = new THREE.WebGLRenderTarget(RIP_N, RIP_N, {
    type: COLOR_RT_TYPE, format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: false
  });
  rt.texture.generateMipmaps = false;
  return rt;
}
const rtA = ripRT(), rtB = ripRT();
let cur = rtA, prv = rtB;

export const ripCenter = new THREE.Vector2(0, 0);

const MAX_DROPS = 16;
const drops = [];                                  // {x, z, r, a} queued impulses
const dropData = new Float32Array(MAX_DROPS * 4);

/* two dispersion bands in one texture: rg = (h,v) of the long-wave band,
   ba = (h,v) of the short-wave band. Real capillary-gravity rings are
   dispersive — wavelength sets speed — which a single wave equation can't
   do. Two bands with different c and damping give the visible split: a
   fast broad ring racing ahead, tight slow ripples trailing behind. */
const stepPass = makePass(`${GL_HEAD}
uniform sampler2D uPrev;
uniform float uN, uDt, uSize;
uniform vec2  uC2, uDamp;          // per-band wave speed² and damping
uniform vec2  uShift;              // texel shift when the grid recentres
uniform vec2  uAdvect;             // wind-drift advection, uv per second
uniform vec4  uDrops[${MAX_DROPS}];  // xy = uv, z = radius(uv), w = amplitude
uniform int   uDropCount;
layout(location=0) out vec4 oC;
void main(){
  vec2 uvDst = gl_FragCoord.xy/uN;       // texel in the recentred grid
  /* semi-Lagrangian: sample upstream so rings drift with the wind/current */
  vec2 uv    = uvDst + uShift - uAdvect*uDt;
  float t = 1.0/uN;
  vec4 hv = vec4(0.0);
  vec2 lap = vec2(0.0);
  if (uv.x >= t && uv.x <= 1.0-t && uv.y >= t && uv.y <= 1.0-t){
    hv = texture(uPrev, uv);
    vec2 l = texture(uPrev, uv - vec2(t,0.0)).rb + texture(uPrev, uv + vec2(t,0.0)).rb
           + texture(uPrev, uv - vec2(0.0,t)).rb + texture(uPrev, uv + vec2(0.0,t)).rb;
    lap = (l - 4.0*hv.xz)*(uN*uN)/(uSize*uSize);
  }
  /* sponge layer: absorb energy near the domain edge to kill reflections */
  vec2 m = abs(uvDst - 0.5);
  float sponge = 1.0 - smoothstep(0.40, 0.5, max(m.x, m.y))*0.20;
  vec2 v = (hv.yw + uDt*uC2*lap)*uDamp*sponge;
  vec2 h = (hv.xz + uDt*v)*uDamp*sponge;
  for (int i = 0; i < ${MAX_DROPS}; i++){
    if (i >= uDropCount) break;
    vec4 d = uDrops[i];
    /* long band: full-radius mexican hat (volume-preserving splash) */
    float q = length(uvDst - d.xy)/max(d.z, 1e-5);
    if (q < 1.0){
      float g = exp(-q*q*4.0);
      h.x += d.w*(1.0 - 2.0*q*q)*g;
    }
    /* short band: tighter impulse, slightly weaker */
    float q2 = length(uvDst - d.xy)/max(d.z*0.5, 1e-5);
    if (q2 < 1.0){
      float g2 = exp(-q2*q2*4.0);
      h.y += d.w*0.7*(1.0 - 2.0*q2*q2)*g2;
    }
  }
  oC = vec4(h.x, v.x, h.y, v.y);
}`, {
  uPrev:{value:null}, uN:{value:RIP_N}, uDt:{value:0.016},
  uC2:{value:new THREE.Vector2(16.0, 2.6)},
  uDamp:{value:new THREE.Vector2(0.998, 0.99)}, uSize:{value:RIP_SIZE},
  uShift:{value:new THREE.Vector2()}, uAdvect:{value:new THREE.Vector2()},
  uDrops:{value:dropData}, uDropCount:{value:0}
});

export function addDrop(wx, wz, radiusM, amp){
  if (drops.length >= MAX_DROPS) return;
  drops.push({ x: wx, z: wz, r: radiusM, a: amp });
}

const _tmp = new THREE.Vector2();
let idleT = 999;                            // seconds since last excitation

/* true while the field carries visible energy — lets the caller skip
   both this GPU pass and the surface shader's ripple sampling */
export function ripplesActive(){ return idleT < 12; }

export function stepRipples(dt, camX, camZ){
  /* idle sleep: with no rain and no queued drops the field decays to
     nothing in ~10 s (damp 0.72^t) — stop burning a GPU pass on it */
  if (WX.ringFlux > 0 || drops.length > 0) idleT = 0; else idleT += dt;
  if (!ripplesActive()) return;

  /* recentre the grid on the camera in whole-texel steps so the field
     translates without resampling blur */
  const texel = RIP_SIZE / RIP_N;
  const tx = Math.round((camX - ripCenter.x) / texel);
  const tz = Math.round((camZ - ripCenter.y) / texel);
  _tmp.set(tx / RIP_N, tz / RIP_N);
  ripCenter.x += tx * texel;
  ripCenter.y += tz * texel;

  /* Rain: Poisson drop injection over the visible domain.
     The expected number per frame is the PHYSICAL flux of drops large
     enough to leave a resolvable ring (D ≥ 2 mm, precip.dropFlux — 3.5 m⁻²s⁻¹
     at 1 mm/h, 136 at 10, 849 at 50) × the field area (RIP_SIZE² ≈ 2.9 ha).
     That is 10⁵–10⁷ impacts per second: far beyond MAX_DROPS per frame,
     so the injected rings are a sub-sample whose STATISTICS are right
     (crater size ∝ D, Poisson arrivals) while the diffuse roughness of
     the unresolved millions is carried by uRainMSS in the surface shader.
     Crater radius and amplitude follow Worthington (1908) / Rein (1993):
     the cavity radius is ~3–4 D at closure and the first capillary ring
     travels out from it; with the 33 cm texel a ring below ~25 cm radius
     cannot be represented, so radius = 0.25 + 0.12·D m, amplitude
     (6 + 4·D) mm × splashStrength. */
  if (WX.ringFlux > 0){
    const area = RIP_SIZE * RIP_SIZE * 0.85;
    let n = Math.min(WX.ringFlux * area * dt, MAX_DROPS);
    while (n > 0 && drops.length < MAX_DROPS){
      if (n < 1 && random() > n) break;
      const D = 2.0 - Math.log(Math.max(random(), 1e-4)) / WX.lambda;   // mm, DSD tail ≥ 2 mm
      addDrop(
        ripCenter.x + (random() - 0.5) * RIP_SIZE * 0.92,
        ripCenter.y + (random() - 0.5) * RIP_SIZE * 0.92,
        0.25 + 0.12 * D,
        (0.006 + 0.004 * D) * P.splashStrength
      );
      n -= 1;
    }
  }

  const u = stepPass.u;
  u.uDt.value = Math.min(dt, 1 / 30);
  /* dispersion: long band races at c=4 m/s, capillary band trails at
     c≈1.6 m/s and dies faster (viscous damping grows with k²) */
  u.uC2.value.set(16.0, 2.6);
  u.uDamp.value.set(Math.pow(0.72, u.uDt.value), Math.pow(0.40, u.uDt.value));
  u.uShift.value.copy(_tmp);
  /* rings drift with the wind-driven surface current (~1.5% of U10) */
  const ang = P.windDir * Math.PI / 180;
  const drift = 0.015 * P.windSpeed;        // m/s
  u.uAdvect.value.set(Math.cos(ang) * drift / RIP_SIZE, Math.sin(ang) * drift / RIP_SIZE);

  const nd = Math.min(drops.length, MAX_DROPS);
  for (let i = 0; i < nd; i++){
    const d = drops[i];
    dropData[i * 4]     = (d.x - ripCenter.x) / RIP_SIZE + 0.5;
    dropData[i * 4 + 1] = (d.z - ripCenter.y) / RIP_SIZE + 0.5;
    dropData[i * 4 + 2] = d.r / RIP_SIZE;
    dropData[i * 4 + 3] = d.a;
  }
  u.uDropCount.value = nd;
  drops.length = 0;

  u.uPrev.value = cur.texture;
  stepPass.to(prv);
  const t = cur; cur = prv; prv = t;
}

export function rippleTexture(){ return cur.texture; }

export function clearRipples(){
  renderer.setClearColor(0x000000, 1);
  [rtA, rtB].forEach(rt => { renderer.setRenderTarget(rt); renderer.clear(true, false, false); });
  renderer.setRenderTarget(null);
}
