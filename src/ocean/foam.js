/* ── temporal foam: inject (J<threshold), wind-advect, diffuse, decay ──
   Production is calibrated to the Monahan–Gitling–Lutney spray law
   (W = 3.84e-6·U10^3.41): the injection amplitude scales with the
   normalized spray flux so whitecap output follows the physical wind
   dependence. Normalized to U10 = MONAHAN_REF_U10 (the wind the look was
   tuned at) so the shipped default is unchanged. See tools/probes.mjs
   for the reference table and the CI guard on the same constants. */
import * as THREE from 'three';
import { N, CASC, CASC_L, P } from '../config.js';
import { makePass, renderer } from '../gfx.js';
import { GL_HEAD } from '../shaders/chunks.js';
import { foamRT } from './rt.js';

/* Monahan spray-flux calibration (must match tools/probes.mjs).
   W(U10) = MONAHAN_K · U10^MONAHAN_P; we use the ratio to the reference
   wind so only the wind-dependence is applied, not the absolute flux. */
export const MONAHAN_K = 3.84e-6;
export const MONAHAN_P = 3.41;
export const MONAHAN_REF_U10 = 11.0;
export function monahanFactor(u10){
  const u = Math.max(0, u10);
  return Math.pow(u / MONAHAN_REF_U10, MONAHAN_P);   // 1.0 at the ref wind
}

export let foamIdx = 0;

const foamPass = makePass(`${GL_HEAD}
uniform sampler2D uDisp, uPrev;
uniform float uN, uThresh, uStrength, uDecay, uDt, uMonahan;
uniform vec2  uAdv;          // wind drift in tile-UV per second
layout(location=0) out vec4 oFoam;
void main(){
  vec2 uv = gl_FragCoord.xy/uN;
  float J  = texture(uDisp, uv).w;
  /* Monahan production: the spray flux scales how much foam a steepening
     (J<threshold) produces. At U10<~5.6 the factor is <0.1, so the sea
     is essentially foam-free in light wind, exactly as the law dictates. */
  float inj = sat((uThresh - J)*uStrength*uMonahan);
  vec2 puv = uv - uAdv*uDt;          // semi-Lagrangian advection with the wind
  float t = 1.0/uN;
  float p = texture(uPrev, puv).r*0.40
          + (texture(uPrev, puv + vec2( t, 0.0)).r + texture(uPrev, puv + vec2(-t, 0.0)).r
          +  texture(uPrev, puv + vec2(0.0, t)).r + texture(uPrev, puv + vec2(0.0,-t)).r)*0.12
          + (texture(uPrev, puv + vec2( t, t)).r + texture(uPrev, puv + vec2( t,-t)).r
          +  texture(uPrev, puv + vec2(-t, t)).r + texture(uPrev, puv + vec2(-t,-t)).r)*0.03;
  p *= exp(-uDecay*uDt);
  oFoam = vec4(max(p - 0.03*uDt, inj));
}`, { uDisp:{value:null}, uPrev:{value:null}, uN:{value:N},
      uThresh:{value:0.6}, uStrength:{value:1}, uDecay:{value:0.4}, uDt:{value:0.016},
      uMonahan:{value:monahanFactor(P.windSpeed)},
      uAdv:{value:new THREE.Vector2()} });
/* exported for the harness (reads the live production factor) */
export { foamPass };

/* advance foam for one cascade (dispTex = its displacement+J field) */
export function stepFoam(c, dispTex, dt){
  const ang = P.windDir * Math.PI / 180;
  const drift = 0.008 * P.windSpeed * P.foamDrift;   // surface drift ≈ 0.8% of U10
  foamPass.u.uDisp.value = dispTex;
  foamPass.u.uPrev.value = foamRT[c][foamIdx].texture;
  foamPass.u.uThresh.value = P.foamThreshold;
  foamPass.u.uStrength.value = P.foamStrength;
  foamPass.u.uDecay.value = P.foamDecay;
  foamPass.u.uDt.value = dt;
  /* production follows the Monahan spray flux (normalized to ref wind) */
  foamPass.u.uMonahan.value = monahanFactor(P.windSpeed);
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
