/* ══════════════════════════════════════════════════════════════════════
   INTERACTIVE RIPPLES — 2-D damped wave equation on a camera-following
   GPU grid.  Rain drops and user splashes inject impulses; the field is
   added to the FFT displacement and its gradient perturbs the normal.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { RIP_N, RIP_SIZE, P } from '../config.js';
import { makePass, renderer } from '../gfx.js';
import { GL_HEAD } from '../shaders/chunks.js';

/* rg = (height, velocity) — half-float, linear, clamped */
function ripRT(){
  const rt = new THREE.WebGLRenderTarget(RIP_N, RIP_N, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat,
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

const stepPass = makePass(`${GL_HEAD}
uniform sampler2D uPrev;
uniform float uN, uDt, uC2, uDamp, uSize;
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
  vec2 hv = vec2(0.0);
  float lap = 0.0;
  if (uv.x >= t && uv.x <= 1.0-t && uv.y >= t && uv.y <= 1.0-t){
    hv = texture(uPrev, uv).rg;
    float l = texture(uPrev, uv - vec2(t,0.0)).r + texture(uPrev, uv + vec2(t,0.0)).r
            + texture(uPrev, uv - vec2(0.0,t)).r + texture(uPrev, uv + vec2(0.0,t)).r;
    lap = (l - 4.0*hv.x)*(uN*uN)/(uSize*uSize);
  }
  /* sponge layer: absorb energy near the domain edge to kill reflections */
  vec2 m = abs(uvDst - 0.5);
  float sponge = 1.0 - smoothstep(0.40, 0.5, max(m.x, m.y))*0.20;
  float v = (hv.y + uDt*uC2*lap)*uDamp*sponge;
  float h = (hv.x + uDt*v)*uDamp*sponge;
  for (int i = 0; i < ${MAX_DROPS}; i++){
    if (i >= uDropCount) break;
    vec4 d = uDrops[i];
    float q = length(uvDst - d.xy)/max(d.z, 1e-5);
    if (q < 1.0){
      float g = exp(-q*q*4.0);
      h += d.w*(1.0 - 2.0*q*q)*g;     // mexican-hat: volume-preserving splash
    }
  }
  oC = vec4(h, v, 0.0, 0.0);
}`, {
  uPrev:{value:null}, uN:{value:RIP_N}, uDt:{value:0.016}, uC2:{value:4.0},
  uDamp:{value:0.998}, uSize:{value:RIP_SIZE}, uShift:{value:new THREE.Vector2()},
  uAdvect:{value:new THREE.Vector2()},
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
  if (P.rain > 0 || drops.length > 0) idleT = 0; else idleT += dt;
  if (!ripplesActive()) return;

  /* recentre the grid on the camera in whole-texel steps so the field
     translates without resampling blur */
  const texel = RIP_SIZE / RIP_N;
  const tx = Math.round((camX - ripCenter.x) / texel);
  const tz = Math.round((camZ - ripCenter.y) / texel);
  _tmp.set(tx / RIP_N, tz / RIP_N);
  ripCenter.x += tx * texel;
  ripCenter.y += tz * texel;

  /* rain: Poisson-ish drop injection over the visible domain */
  if (P.rain > 0){
    let n = P.rain * dt;
    while (n > 0 && drops.length < MAX_DROPS){
      if (n < 1 && Math.random() > n) break;
      addDrop(
        ripCenter.x + (Math.random() - 0.5) * RIP_SIZE * 0.92,
        ripCenter.y + (Math.random() - 0.5) * RIP_SIZE * 0.92,
        0.35 + Math.random() * 0.45,
        (0.010 + Math.random() * 0.022) * P.splashStrength
      );
      n -= 1;
    }
  }

  const u = stepPass.u;
  u.uDt.value = Math.min(dt, 1 / 30);
  u.uC2.value = 16.0;                       // wave speed² (m²/s²) → c = 4 m/s
  u.uDamp.value = Math.pow(0.72, u.uDt.value);   // ~exponential energy loss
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
