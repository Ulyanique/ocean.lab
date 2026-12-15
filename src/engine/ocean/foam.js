/* ── temporal foam: whitecaps from the λmin breaking test ──────────────
   Model follows Tessendorf–Reinhard–Gao 2023 ("Whitecap Phenomenology for
   Ocean Surface Simulation"): where the minimum eigenvalue λmin of the
   horizontal-displacement Jacobian drops below a threshold λT the foam
   *recharges* to full strength; everywhere else it decays with half-life τ.
   The whitecap fraction is the mean of the resulting field, W = ⟨O⟩, which
   is calibrated to the Monahan law W = 3.84e-6·U10^3.41 (see tools/probes
   and tools/harness for the locked constants).

   Why recharge+decay and not amplitude injection?  The paper's O evolves as
   O(x,t+Δt) = max(O·e^(−Δt/τ), Θ(λT − λmin)) — a breaker recharges the
   foam to full strength, the map decays in between.  An amplitude term
   (λT − λmin)·strength is unbounded: at high wind λmin is deeply negative
   over most of the surface and the injection saturates the whole field to
   opaque (≈100% coverage), while the binary test caps each texel at 1. */
import * as THREE from 'three';
import { N, CASC, CASC_L, P } from '../config.js';
import { makePass, renderer } from '../gfx.js';
import { GL_HEAD } from '../shaders/chunks.js';
import { foamRT } from './rt.js';

/* Monahan whitecap-fraction law (calibration reference; must match
   tools/probes.mjs).  W(U10) = MONAHAN_K · U10^MONAHAN_P. */
export const MONAHAN_K = 3.84e-6;
export const MONAHAN_P = 3.41;
export const MONAHAN_REF_U10 = 11.0;
/* Monahan whitecap fraction at the reference wind — the value the λT
   threshold is tuned to reproduce (see FOAM_LAMBDA_T_REF below). */
export const MONAHAN_W_REF = MONAHAN_K * Math.pow(MONAHAN_REF_U10, MONAHAN_P);
/* Foam persistence reference: τ ≈ 3.9·√(L/Lref) seconds — a whitecap on a
   wavelength L lives ~3.9 s at the reference length.  Each cascade has its
   own characteristic wavelength (its tile size CASC_L), so long waves keep
   foam far longer than short ripples. */
export const FOAM_TAU_REF = 3.9;
/* Breaking threshold λT (default sea state: chop 1.30, amplitude 1.0).
   With a binary recharge the whitecap fraction W = ⟨O⟩ is monotone in the
   fraction of the field below λT, so λT is chosen to reproduce the Monahan
   law.  The λmin CDF shifts with wind (steeper seas at higher U10), which
   makes the matching λT rise with wind: the measured curve is
       λT(U10) ≈ FOAM_LAMBDA_T_REF + FOAM_LAMBDA_T_SLOPE·(U10 − MONAHAN_REF_U10)
   fitted by tools/foam-cal.mjs at steady state (≈0.70 at 8 m/s →
   ≈0.75 at 24 m/s).  P.foamThreshold is therefore the threshold *at the
   reference wind*; the UI «Порог обрушения» slider offsets the physical
   curve. */
export const FOAM_LAMBDA_T_REF = 0.71;
export const FOAM_LAMBDA_T_SLOPE = 0.0034;
export function monahanFactor(u10){
  const u = Math.max(0, u10);
  return Math.pow(u / MONAHAN_REF_U10, MONAHAN_P);   // 1.0 at the ref wind
}

export let foamIdx = 0;

const foamPass = makePass(`${GL_HEAD}
uniform sampler2D uDisp, uPrev;
uniform float uN, uThresh, uStrength, uDecay, uDt;
uniform vec2  uAdv;          // wind drift in tile-UV per second
layout(location=0) out vec4 oFoam;
void main(){
  vec2 uv = gl_FragCoord.xy/uN;
  float lambdaMin = texture(uDisp, uv).w;   // min eigenvalue of the displacement Jacobian
  /* Binary whitecap recharge: Θ(λT − λmin).  A breaker recharges the foam
     to full strength (uStrength is the recharge height, clamped to 1). */
  float recharge = lambdaMin < uThresh ? clamp(uStrength, 0.0, 1.0) : 0.0;
  vec2 puv = uv - uAdv*uDt;          // semi-Lagrangian advection with the wind
  float t = 1.0/uN;
  float p = texture(uPrev, puv).r*0.40
          + (texture(uPrev, puv + vec2( t, 0.0)).r + texture(uPrev, puv + vec2(-t, 0.0)).r
          +  texture(uPrev, puv + vec2(0.0, t)).r + texture(uPrev, puv + vec2(0.0,-t)).r)*0.12
          + (texture(uPrev, puv + vec2( t, t)).r + texture(uPrev, puv + vec2( t,-t)).r
          +  texture(uPrev, puv + vec2(-t, t)).r + texture(uPrev, puv + vec2(-t,-t)).r)*0.03;
  p *= exp(-uDecay*uDt);
  oFoam = vec4(max(p, recharge));
}`, { uDisp:{value:null}, uPrev:{value:null}, uN:{value:N},
      uThresh:{value:FOAM_LAMBDA_T_REF}, uStrength:{value:1}, uDecay:{value:0.4}, uDt:{value:0.016},
      uAdv:{value:new THREE.Vector2()} });
/* exported for the harness (reads the live uniforms) */
export { foamPass };

/* advance foam for one cascade (dispTex = its displacement + λmin field) */
export function stepFoam(c, dispTex, dt){
  const ang = P.windDir * Math.PI / 180;
  const drift = 0.008 * P.windSpeed * P.foamDrift;   // surface drift ≈ 0.8% of U10
  foamPass.u.uDisp.value = dispTex;
  foamPass.u.uPrev.value = foamRT[c][foamIdx].texture;
  /* Wind-dependent breaking threshold: P.foamThreshold is the λT at the
     reference wind; the λmin CDF shift with U10 is folded in as the
     calibrated slope so W tracks Monahan = 3.84e-6·U10^3.41. */
  foamPass.u.uThresh.value = P.foamThreshold
    + FOAM_LAMBDA_T_SLOPE * (P.windSpeed - MONAHAN_REF_U10);
  foamPass.u.uStrength.value = P.foamStrength;
  /* Persistent accumulator: decay rate = 1/τ with τ ≈ 3.9·√(L/Lref),
     L = this cascade's tile size.  P.foamDecay scales the physical rate
     (1 = physical), so the UI «Затухание» slider keeps its meaning. */
  const tau = FOAM_TAU_REF * Math.sqrt(CASC_L[c] / CASC_L[0]);
  foamPass.u.uDecay.value = P.foamDecay / tau;
  foamPass.u.uDt.value = dt;
  foamPass.u.uAdv.value.set(Math.cos(ang) * drift / CASC_L[c], Math.sin(ang) * drift / CASC_L[c]);
  foamPass.to(foamRT[c][1 - foamIdx]);
}

export function swapFoam(){ foamIdx = 1 - foamIdx; }

export function clearFoam(){
  renderer.setClearColor(0x000000, 1);
  for (let c = 0; c < CASC; c++) for (let i = 0; i < 2; i++){
    renderer.setRenderTarget(foamRT[c][i]); renderer.clear(true, false, false);
  }
  renderer.setRenderTarget(null);
}
