/* ══════════════════════════════════════════════════════════════════════
   GERSTNER FALLBACK — analytic wave sum for weak GPUs.
   Writes EXACTLY the same MRT layout as the FFT assemble pass
   (oDisp = Dx·λ, Dy, Dz·λ, J | oDeriv = dDy/dx, dDy/dz, dxx·λ, dzz·λ),
   so the entire downstream pipeline — surface shader, Jacobian foam,
   buoys, height probe, boat — is untouched. One fullscreen pass per
   cascade replaces spec + 18 butterfly + assemble (20 passes → 1).
   Wave vectors sit on the tile's integer lattice k = 2π/L·(i,j), so the
   texture wraps seamlessly like the IFFT output does.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { N, CASC, CASC_L, P, F } from '../config.js';
import { makePass } from '../gfx.js';
import { GL_HEAD, GL_DISPERSION } from '../shaders/chunks.js';

const K = 20;                              // waves per cascade
const waveData = [];                       // per cascade: vec4(kx, kz, amp, phase0)
for (let c = 0; c < CASC; c++) waveData.push(new Float32Array(K * 4));

const gerstPass = makePass(`${GL_HEAD}${GL_DISPERSION}
uniform vec4  uWv[${K}];      // (kx, kz, amplitude, phase offset)
uniform float uN, uL, uTime, uDepth, uChop, uH2;
layout(location=0) out vec4 oDisp;
layout(location=1) out vec4 oDeriv;
void main(){
  vec2 p = gl_FragCoord.xy/uN*uL;
  float Dx = 0.0, Dy = 0.0, Dz = 0.0;
  float dyx = 0.0, dyz = 0.0, dxx = 0.0, dzz = 0.0, dxz = 0.0;
  for (int i = 0; i < ${K}; i++){
    vec2  k  = uWv[i].xy;
    float a  = uWv[i].z;
    if (a < 1e-7) continue;
    float kl = max(length(k), 1e-6);
    vec2  kn = k/kl;
    float ph = dot(k, p) - dispW(kl, uDepth)*uTime + uWv[i].w;
    float c = cos(ph), s = sin(ph);
    Dy  += a*c;
    Dx  -= a*kn.x*s;   Dz  -= a*kn.y*s;
    dyx -= a*k.x*s;    dyz -= a*k.y*s;
    dxx -= a*kn.x*k.x*c;  dzz -= a*kn.y*k.y*c;  dxz -= a*kn.x*k.y*c;
    /* Stokes 2nd harmonic of this wave: η2 = (k·a²/2)·cos(2θ) — sharp crests,
       flat troughs.  Only the height + its derivatives get it (mirror of the
       FFT backend, where h2(k)=(k/2)·h(k/2)² carries the same physics). */
    float fade = smoothstep(0.5, 2.0, kl*0.5*uDepth);
    float h2   = uH2*(0.5*kl*a*a)*fade;
    if (h2 > 1e-7){
      float c2 = cos(2.0*ph), s2 = sin(2.0*ph);
      Dy  += h2*c2;
      dyx -= 2.0*h2*k.x*s2;   dyz -= 2.0*h2*k.y*s2;
    }
  }
  float lam = uChop;
  /* Min eigenvalue of the symmetric horizontal-displacement Jacobian —
     the correct breaking criterion (determinant misses one-sided folds). */
  float a = 1.0 + dxx*lam, c = 1.0 + dzz*lam, b = dxz*lam;
  float lambdaMin = 0.5*(a + c) - sqrt(max(0.25*(a - c)*(a - c) + b*b, 0.0));
  oDisp  = vec4(Dx*lam, Dy, Dz*lam, lambdaMin);
  oDeriv = vec4(dyx, dyz, dxx*lam, dzz*lam);
}`, { uWv:{ value: null }, uN:{ value: N }, uL:{ value: 1 },
      uTime:{ value: 0 }, uDepth:{ value: 1 }, uChop:{ value: 1 }, uH2:{ value: 1 } });

/* deterministic PRNG so rebuilds are stable for identical parameters */
function lcg(seed){
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
}

/* pick K lattice waves per cascade, importance-weighted by a PM-shaped
   spectrum with cosⁿ directional spreading; total variance per cascade
   follows a fixed split so Hs roughly tracks the wind like the FFT does */
export function rebuildGerstnerWaves(){
  const g = 9.81;
  const U = Math.max(P.windSpeed, 1.0);
  const kp = g / (U * U) * 0.95;                     // PM peak wavenumber
  const Hs = 0.21 * U * U / g * P.amplitude;         // fully-developed Hs
  const varSplit = [0.75, 0.22, 0.03];
  const wdir = P.windDir * Math.PI / 180;
  const wx = Math.cos(wdir), wz = Math.sin(wdir);
  const sPow = 2.0 / Math.max(P.spread, 0.06);

  for (let c = 0; c < CASC; c++){
    const L = CASC_L[c], dk = 2 * Math.PI / L;
    const rnd = lcg(7919 * (c + 1) + 17);
    const cand = [];
    for (let tries = 0; tries < 400; tries++){
      const i = Math.round((rnd() - 0.5) * 24);
      const j = Math.round((rnd() - 0.5) * 24);
      if (!i && !j) continue;
      const kx = dk * i, kz = dk * j, kl = Math.hypot(kx, kz);
      /* PM shape: exp(-1.25 (kp/k)²) / k⁴, directional cosⁿ toward wind */
      const cd = (kx * wx + kz * wz) / kl;
      if (cd < 0.05) continue;
      const w = Math.exp(-1.25 * (kp / kl) ** 2) / kl ** 4 * Math.pow(cd, sPow);
      if (w > 0) cand.push({ kx, kz, w, ph: rnd() * Math.PI * 2 });
    }
    cand.sort((a, b) => b.w - a.w);
    const picks = cand.slice(0, K);
    const wSum = picks.reduce((s, p) => s + p.w, 0) || 1;
    const varC = (Hs / 4) ** 2 * varSplit[c];
    const d = waveData[c];
    d.fill(0);
    picks.forEach((p, i) => {
      d[i * 4]     = p.kx;
      d[i * 4 + 1] = p.kz;
      d[i * 4 + 2] = Math.sqrt(2 * varC * p.w / wSum);
      d[i * 4 + 3] = p.ph;
    });
    /* deterministic swell rides in cascade 0, snapped to the lattice */
    if (c === 0 && F.swell2 && P.swellHs > 0.01){
      const om = 2 * Math.PI / Math.max(P.swellPeriod, 3);
      const ks = om * om / g;
      const sd = P.swellDir * Math.PI / 180;
      const si = Math.max(1, Math.round(ks * Math.cos(sd) / dk));
      const sj = Math.round(ks * Math.sin(sd) / dk);
      for (let n = 0; n < 2; n++){
        const o = (K - 1 - n) * 4;
        d[o]     = dk * si;
        d[o + 1] = dk * (sj + n);                      // slight direction split
        d[o + 2] = P.swellHs * 0.25;
        d[o + 3] = n * 2.1;
      }
    }
  }
}

export function runGerstner(c, t, resTarget){
  gerstPass.u.uWv.value = waveData[c];
  gerstPass.u.uL.value = CASC_L[c];
  gerstPass.u.uTime.value = t;
  gerstPass.u.uDepth.value = P.depth;
  gerstPass.u.uChop.value = P.choppiness;
  gerstPass.u.uH2.value = P.h2Strength;
  gerstPass.to(resTarget);
}
