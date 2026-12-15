/* ── measured auto-exposure: log-average scene luminance, GPU-resident ──
   The eye-adaptation model in uniformSync.js estimates exposure from the
   solar elevation alone.  The reference probes showed what that costs:
   daylight lands at LDR Y50 = 0.92 (washed out, no contrast), sunrise at
   0.18 and golden-hour at 0.23 (murky), because the heuristic cannot see
   how much of the frame is bright fog, dark water or sun glare.

   This module measures the frame instead, entirely on the GPU:
     1. a 32×32 pass reduces the resolved HDR scene (plus the fog bank that
        will be composited over it) to log2 luminance, clamped to a sane
        EV window so the solar disc and single fireflies cannot dominate;
     2. a 1×1 pass averages the grid (centre-weighted) and blends it into
        a ping-pong 1×1 adaptation texture with fast-bright / slow-dark
        rates;
     3. the final composite reads that texel and applies
        gain = clamp(key / 2^EV, lo, hi) — the bounds come from the
        heuristic, so it still supplies the night floor and daytime
        ceiling while the level itself becomes scene-driven.
   No readback, no pipeline stall, no frame of latency, deterministic in
   reference mode (fixed dt → fixed blend).  A tiny async readback exists
   only for the HUD (autoExposureState). */
import * as THREE from 'three';
import { P, REPRO_MODE } from '../config.js';
import { makePass, renderer, COLOR_RT_TYPE } from '../gfx.js';
import { GL_HEAD } from '../shaders/head.js';

const RED = 32;
function smallRT(w, h){
  return new THREE.WebGLRenderTarget(w, h, {
    type: COLOR_RT_TYPE, format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: false });
}
const lumRT = smallRT(RED, RED);
let adaptA = smallRT(1, 1), adaptB = smallRT(1, 1);

/* EV window: anything below 2^-8 is treated as black (night sky between
   stars must not drag the average down to "expose for the void"), anything
   above 2^6 is a light source and saturates. */
export const EV_MIN = -8.0, EV_MAX = 6.0;

const lumPass = makePass(`${GL_HEAD}
in vec2 vUv;
uniform sampler2D uScene, uFog;
uniform vec2 uTexel;
uniform float uFogOn;
layout(location=0) out vec4 oC;
void main(){
  /* 4 bilinear taps per 32×32 cell ⇒ 8×8 effective footprint at 1080p */
  vec3 c = texture(uScene, vUv + vec2(-1.0, -1.0)*uTexel).rgb
         + texture(uScene, vUv + vec2( 1.0, -1.0)*uTexel).rgb
         + texture(uScene, vUv + vec2(-1.0,  1.0)*uTexel).rgb
         + texture(uScene, vUv + vec2( 1.0,  1.0)*uTexel).rgb;
  c *= 0.25;
  /* the marine fog bank is composited after the scene: meter what the
     viewer will actually see */
  if (uFogOn > 0.5){ vec4 fg = texture(uFog, vUv); c = c*fg.a + fg.rgb; }
  float Y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float ev = clamp(log2(max(Y, 1e-6)), ${EV_MIN.toFixed(1)}, ${EV_MAX.toFixed(1)});
  oC = vec4(ev, 0.0, 0.0, 1.0);
}`, { uScene:{ value: null }, uFog:{ value: null }, uTexel:{ value: new THREE.Vector2() }, uFogOn:{ value: 0 } });

const avgPass = makePass(`${GL_HEAD}
uniform sampler2D uLum, uPrev;
uniform float uStepUp, uStepDown;   // per-frame blend toward brighter / darker exposure
layout(location=0) out vec4 oC;
void main(){
  float s = 0.0;
  for (int y = 0; y < ${RED}; y++)
    for (int x = 0; x < ${RED}; x++)
      s += texelFetch(uLum, ivec2(x, y), 0).r;
  float ev = s/float(${RED*RED});
  /* centre-weighted: the middle 50 % of the frame counts twice — the
     horizon band is where the eye actually meters */
  float c = 0.0;
  for (int y = ${RED/4}; y < ${RED*3/4}; y++)
    for (int x = ${RED/4}; x < ${RED*3/4}; x++)
      c += texelFetch(uLum, ivec2(x, y), 0).r;
  ev = mix(ev, c/float(${(RED/2)*(RED/2)}), 0.5);
  vec4 prev = texelFetch(uPrev, ivec2(0), 0);
  /* a brighter scene (higher EV) means the exposure must come DOWN — the
     eye does that fast (pupil); dark recovery is slow */
  float step = ev > prev.r ? uStepDown : uStepUp;
  float out_ev = prev.a > 0.5 ? mix(prev.r, ev, step) : ev;
  oC = vec4(out_ev, 0.0, 0.0, 1.0);
}`, { uLum:{ value: lumRT.texture }, uPrev:{ value: null }, uStepUp:{ value: 1 }, uStepDown:{ value: 1 } });

let first = true;

/* Runs on the pre-exposure resolved scene (TAA output) and updates the 1×1
   adaptation texture the final pass reads.  Returns that texture (or null
   when metering is off). */
export function measureExposure(sceneTex, w, h, dt, fogTex, fogOn){
  if (!P.autoExposure){ first = true; return null; }
  lumPass.u.uScene.value = sceneTex;
  lumPass.u.uFog.value = fogTex || null;
  lumPass.u.uFogOn.value = (fogOn && fogTex) ? 1.0 : 0.0;
  lumPass.u.uTexel.value.set(1/w, 1/h);
  lumPass.to(lumRT);
  avgPass.u.uPrev.value = first ? null : adaptB.texture;
  if (first){ avgPass.u.uStepUp.value = avgPass.u.uStepDown.value = 1.0; }
  else if (REPRO_MODE){ avgPass.u.uStepUp.value = avgPass.u.uStepDown.value = 1.0; }
  else {
    avgPass.u.uStepDown.value = 1 - Math.exp(-dt*3.0);   // bright → fast
    avgPass.u.uStepUp.value   = 1 - Math.exp(-dt*0.6);   // dark → slow
  }
  avgPass.to(adaptA);
  const t = adaptA; adaptA = adaptB; adaptB = t;        // adaptB = latest
  first = false;
  return adaptB.texture;
}

/* HUD-only readback of the current adaptation EV (async, best-effort) */
const _buf = new Float32Array(4);
let _pending = false, _ev = null;
export function autoExposureState(){
  if (P.autoExposure && !first && !_pending && typeof renderer.readRenderTargetPixelsAsync === 'function'){
    _pending = true;
    renderer.readRenderTargetPixelsAsync(adaptB, 0, 0, 1, 1, _buf)
      .then(() => { _ev = _buf[0]; _pending = false; })
      .catch(() => { _pending = false; });
  }
  return { measuredEV: _ev, on: !!P.autoExposure };
}
