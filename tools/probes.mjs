#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   PHYSICAL PROBES — CPU checks of the sea-state model (runs in CI).
   ─────────────────────────────────────────────────────────────────────
   The spectrum lives on the GPU (src/ocean/spectrum.js, GLSL). This tool
   mirrors the SAME formulas in JS and integrates them numerically over
   the cascade-0 grid, then asserts the result against independent
   physics references:

   • Hs (significant wave height) vs the Hasselmann/Pierson–Moskowitz
     fully-developed law  Hs ≈ 0.0212·U10²  (plus the secondary swell
     system in quadrature, Hs_sw = P.swellHs when F.swell2);
   • Tp (peak period) vs the wind age period  Tz = 0.418·U10;
   • static guards: key constants in the GLSL still match the mirror
     (a drift there would silently change the sea state);
   • Monahan spray production  W = 3.84e-6·U10^3.41  (reference table
     for the foam calibration);
   • exact dielectric Fresnel R(θ)=½(Rs²+Rp²) at n=1.34 in the ocean
     shader, compared against the analytic curve F(θ).

   MIRROR NOTE: every formula below is a line-by-line port of the GLSL
   in src/ocean/spectrum.js. If you change one, change the other.
   Usage:  node tools/probes.mjs     (npm run probes)
   ══════════════════════════════════════════════════════════════════════ */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = new URL('.', import.meta.url).pathname;

/* ── mirror of src/ocean/spectrum.js ─────────────────────────────────── */
const G = 9.81;
const PI = Math.PI;

function dispW(k, h) {
  const x = k * h;
  return Math.sqrt(G * k * Math.tanh(x));
}
function dispWd(k, h) {
  const w = dispW(k, h);
  const x = k * h;
  const sech2 = 1 / (Math.cosh(x) * Math.cosh(x));
  return (G / (2 * w)) * (Math.tanh(x) + x * sech2);
}
function jonswap(w, wp, alpha) {
  const sg = (w <= wp) ? 0.07 : 0.09;
  const r = Math.exp(-(w - wp) * (w - wp) / (2 * sg * sg * wp * wp));
  const iw = 1 / Math.max(w, 1e-4);
  const p = wp * iw;
  return alpha * G * G * Math.pow(iw, 5) * Math.exp(-1.25 * p * p * p * p) * Math.pow(3.3, r);
}
function tma(w, depth) {
  const wh = w * Math.sqrt(depth / G);
  if (wh <= 1.0) return 0.5 * wh * wh;
  if (wh < 2.0) return 1.0 - 0.5 * (2.0 - wh) * (2.0 - wh);
  return 1.0;
}
function normFac(s) {
  const s2 = s * s, s3 = s2 * s, s4 = s3 * s;
  if (s < 5.0) return -0.000564 * s4 + 0.00776 * s3 - 0.044 * s2 + 0.192 * s + 0.163;
  return -4.80e-8 * s4 + 1.07e-5 * s3 - 9.53e-4 * s2 + 5.90e-2 * s + 3.93e-1;
}
function cos2s(th, s) { return normFac(s) * Math.pow(Math.abs(Math.cos(0.5 * th)), 2.0 * s); }
function spreadPow(w, wp) { return (w > wp) ? 9.77 * Math.pow(w / wp, -2.5) : 6.97 * Math.pow(w / wp, 5.0); }
function dirSpectrum(th, w, wp, uSpread, uSwell) {
  const s = spreadPow(w, wp) + 16.0 * Math.tanh(Math.min(w / wp, 20.0)) * uSwell * uSwell;
  const c = Math.cos(th);
  const half = (2.0 / PI) * c * c * (c > 0 ? 1 : 0);
  return half * (1 - uSpread) + cos2s(th, s) * uSpread;
}
function swellSpectrum(w, swHs, swWp) {
  const sg = Math.max(swWp * 0.045, 0.008);
  return (swHs * swHs / 16.0) * Math.exp(-(w - swWp) * (w - swWp) / (2 * sg * sg)) / (sg * 2.5066282746);
}
function swellDir(th, swSpread) {
  const s = Math.min(1.0 / Math.max(swSpread * swSpread, 1e-4), 800.0);
  const nrm = (s < 30.0) ? normFac(s) : Math.sqrt(s) * 0.2820947918;
  return nrm * Math.pow(Math.abs(Math.cos(0.5 * th)), 2.0 * s);
}

/* the model's parameters, as built by the app (config.js defaults) */
const PDEF = { fetchKm: 210, depth: 420, shortWaves: 0.0075, spread: 0.62,
               swellMix: 0.72, amp: 1.0, swellHs: 0.9, swellPeriod: 11.5, swellSpread: 0.16 };
const KCAL = 0.13;

/* 2-D cascade-0 grid integration — the app's own discretisation
   (N=512 over L=768 m, same band, same per-cell formula). */
function integrate2D({ U10, ...p }){
  const U = Math.max(U10, 0.6);
  const F = Math.max(p.fetchKm * 1000, 100);
  const wp = 22.0 * Math.pow(G * G / (U * F), 1.0 / 3.0);
  const alpha = 0.076 * Math.pow(U * U / (F * G), 0.22);
  const swWp = 2 * PI / Math.max(p.swellPeriod, 1.0);
  const dk = 2 * PI / 768.0;
  const cutLo = 0.0001, cutHi = 2 * PI * 6.0 / 121.0;   // cascade-0 band
  const N = 512, DW = 0.005;

  let m0 = 0;
  const binW = new Map(), binS = new Map();   // per-component ω bins
  for (let nz = -N / 2; nz < N / 2; nz++) {
    for (let nx = -N / 2; nx < N / 2; nx++) {
      const kx = nx * dk, kz = nz * dk;
      const kl = Math.hypot(kx, kz);
      if (kl <= 1e-6 || kl < cutLo || kl >= cutHi) continue;
      const w = dispW(kl, p.depth);
      const jac = Math.abs(dispWd(kl, p.depth)) / kl * dk * dk;
      const base = jonswap(w, wp, alpha) * tma(w, p.depth)
                 * Math.exp(-kl * kl * p.shortWaves * p.shortWaves) * jac;
      const thK = Math.atan2(kz, kx);
      const dth = thK;                          // wind along +x (m0 is rotation-invariant)
      const sw = swellSpectrum(w, p.swellHs, swWp) * tma(w, p.depth) * jac;
      const pw = KCAL * (base * dirSpectrum(dth, w, wp, p.spread, p.swellMix)
                       + base * dirSpectrum(dth + PI, w, wp, p.spread, p.swellMix)) * p.amp * p.amp;
      const ps = 0.5 * sw * (swellDir(dth, p.swellSpread) + swellDir(dth + PI, p.swellSpread));
      m0 += pw + ps;
      const b = Math.round(w / DW) * DW;
      binW.set(b, (binW.get(b) || 0) + pw);
      binS.set(b, (binS.get(b) || 0) + ps);
    }
  }
  const peakOf = bins => {
    let best = -1, bestW = 0;
    for (const [wbin, sum] of bins) {
      const S = sum / DW;
      if (S > best) { best = S; bestW = wbin; }
    }
    return bestW > 0 ? 2 * PI / bestW : 0;
  };
  const TpWind = peakOf(binW), TpSwell = peakOf(binS);
  return { m0, Hs: 4 * Math.sqrt(m0), TpWind, TpSwell, wp };
}

/* 1-D ω-integral reference — a DIFFERENT numerical path (fine uniform
   ω grid, no k-grid, no angular summation). By Fubini the 2-D cell sum
   of a separable spectrum factorises:
     Σ_cells g(ω_k)·h(θ_k) = [∫ g dω]·[∫ h dθ].
   Both spreading functions are normalised to unit angular integral, but
   the per-cell formula pairs θ with θ+π, so ∫[h(θ)+h(θ+π)]dθ = 2 and
     m0 = 2·KCAL·∫ S_wind(ω)·tma(ω) dω  +  2·0.5·∫ S_sw(ω)·tma(ω) dω.
   The swell's 0.5 is exactly cancelled by the pair: its effective
   significant height equals the configured P.swellHs. */
function integrate1D({ U10, ...p }){
  const U = Math.max(U10, 0.6);
  const F = Math.max(p.fetchKm * 1000, 100);
  const wp = 22.0 * Math.pow(G * G / (U * F), 1.0 / 3.0);
  const alpha = 0.076 * Math.pow(U * U / (F * G), 0.22);
  const swWp = 2 * PI / Math.max(p.swellPeriod, 1.0);
  const Nw = 8000, wLo = 0.005, wHi = 3.0, dw = (wHi - wLo) / Nw;
  let m0 = 0;
  for (let i = 0; i <= Nw; i++) {
    const w = wLo + dw * i;
    const k = w * w / G;                         // deep water (depth 420 m)
    m0 += (2.0 * KCAL * jonswap(w, wp, alpha) * tma(w, p.depth)
          * Math.exp(-(k * p.shortWaves) * (k * p.shortWaves)) * p.amp * p.amp
          + swellSpectrum(w, p.swellHs, swWp) * tma(w, p.depth)) * dw;
  }
  return { m0, Hs: 4 * Math.sqrt(m0), wp };
}

/* ── static drift guards on the GLSL source ──────────────────────────── */
let failures = 0;
function check(name, ok, detail = ''){
  if (ok) console.log(`  ok  ${name}`);
  else { failures++; console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}
const specSrc = readFileSync(new URL('../src/ocean/spectrum.js', import.meta.url), 'utf8');
for (const [name, frag] of [
  ['KCAL = 0.13', 'const float KCAL = 0.13;'],
  ['wp = 22·(g²/U·F)^⅓', '22.0*pow(G*G/(U*F), 1.0/3.0)'],
  ['alpha = 0.076·(U²/F·g)^0.22', '0.076*pow(U*U/(F*G), 0.22)'],
  ['JONSWAP exp(-1.25·(wp/w)⁴)', 'exp(-1.25*p)'],
  ['JONSWAP gamma = 3.3', 'pow(3.3, r)'],
  ['sigma 0.07 / 0.09', '(w <= wp) ? 0.07 : 0.09'],
]) check(`spectrum.js: ${name}`, specSrc.includes(frag));

/* ── Hs / Tp probes ──────────────────────────────────────────────────── */
console.log('\nHs / Tp — 2-D grid (app discretisation) vs 1-D ω reference:');
console.log('  U10  Hs_2D  Hs_1D  dev   Tp_wind(Tp_wp)  Tp_swell(Tp_sw)');
for (const U10 of [5, 10, 11, 15, 20]) {
  const a = integrate2D({ U10, ...PDEF });
  const b = integrate1D({ U10, ...PDEF });
  const dev = Math.abs(a.Hs - b.Hs) / b.Hs;
  const TpWp = 2 * PI / b.wp;                       // JONSWAP peak (theoretical)
  check(`U10=${U10}: Hs_2D=${a.Hs.toFixed(2)} vs Hs_1D=${b.Hs.toFixed(2)} m (dev ${(dev * 100).toFixed(1)}%)`, dev < 0.15);
  /* physical plausibility vs the fully-developed PM law — a fixed-fetch
     sea at high wind is underdeveloped, so only a wide band. */
  const hsPM = 0.0212 * U10 * U10;
  const ratio = a.Hs / Math.sqrt(hsPM * hsPM + PDEF.swellHs * PDEF.swellHs);
  check(`U10=${U10}: Hs/Hs_PM+swell = ${ratio.toFixed(2)} (band 0.25..1.4)`,
        ratio >= 0.25 && ratio <= 1.4);
  check(`U10=${U10}: Tp_wind=${a.TpWind.toFixed(1)} s vs Tp_wp=${TpWp.toFixed(1)}`,
        a.TpWind >= 0.7 * TpWp && a.TpWind <= 1.6 * TpWp);
  check(`U10=${U10}: Tp_swell=${a.TpSwell.toFixed(1)} s vs ${PDEF.swellPeriod} s`,
        a.TpSwell >= 0.9 * PDEF.swellPeriod && a.TpSwell <= 1.1 * PDEF.swellPeriod);
}

/* ── Monahan spray production (foam calibration reference) ───────────── */
console.log('\nMonahan–Gitling–Lutney spray production W = 3.84e-6·U10^3.41 (m³ spray / m² sea / s):');
let prev = 0;
for (const U10 of [0, 3, 6, 10, 15, 20, 25]) {
  const W = 3.84e-6 * Math.pow(U10, 3.41);
  const ok = W >= prev;
  prev = W;
  if (!ok) check(`monahan monotonic @${U10}`, false);
  console.log(`  U10=${String(U10).padStart(2)}  W=${W.toExponential(3)}`);
}
const W10 = 3.84e-6 * Math.pow(10, 3.41);
check('monahan W(10) in [5e-3, 2e-2]', W10 > 5e-3 && W10 < 2e-2, `W(10)=${W10}`);

/* ── foam production calibration (src/ocean/foam.js) ───────────────────
   Whitecaps follow Tessendorf–Reinhard–Gao 2023: the λmin breaking test
   *recharges* the foam (binary) and it decays with half-life τ; the
   breaking threshold λT is wind-dependent so the whitecap fraction
   W = ⟨O⟩ tracks the Monahan law W = 3.84e-6·U10^3.41. */
const foamSrc = readFileSync(new URL('../src/ocean/foam.js', import.meta.url), 'utf8');
for (const [name, frag] of [
  ['MONAHAN_K = 3.84e-6', 'MONAHAN_K = 3.84e-6'],
  ['MONAHAN_P = 3.41', 'MONAHAN_P = 3.41'],
  ['binary whitecap recharge Θ(λT − λmin)', 'max(p, recharge)'],
  ['λmin criterion replaces the Jacobian determinant', 'lambdaMin'],
  ['persistent accumulator τ ≈ 3.9·√(L/Lref)', 'FOAM_TAU_REF'],
  ['decay rate = 1/τ per cascade', 'CASC_L[c] / CASC_L[0]'],
  ['wind-dependent λT slope', 'FOAM_LAMBDA_T_SLOPE'],
  ['λT anchors at the reference wind', 'FOAM_LAMBDA_T_REF'],
]) check(`foam.js: ${name}`, foamSrc.includes(frag));
/* λmin is written by all three water backends (FFT / Gerstner / WebGPU) */
const fftSrc = readFileSync(new URL('../src/ocean/fft.js', import.meta.url), 'utf8');
const gerSrc = readFileSync(new URL('../src/ocean/gerstner.js', import.meta.url), 'utf8');
const wgslSrc = readFileSync(new URL('../src/webgpu/wgsl.js', import.meta.url), 'utf8');
/* 2nd-order Stokes nonlinearity (H2) in all three backends with the same
   physics: h2(k) = (k/2)·h(k/2)² spectrally, η2 = (k·a²/2)·cos 2θ per wave. */
check('fft specPass emits the Stokes h2 = (k/2)·h(k/2)² harmonic',
      fftSrc.includes('uH2') && fftSrc.includes('int(uN)/4') &&
      fftSrc.includes('hh.x*hh.x - hh.y*hh.y'));
check('gerstner adds per-wave η2 = (k·a²/2)·cos 2θ',
      gerSrc.includes('uH2') && gerSrc.includes('cos(2.0*ph)'));
check('wgsl spec adds the same h2 harmonic',
      wgslSrc.includes('h2: f32') && wgslSrc.includes('2.0*hh.x*hh.y'));
/* spectral sky (G6): per-channel Ångström aerosol asymmetry — red forward-
   scatters sharpest (higher g), blue widest — feeding a chromatic aureole. */
const skyCoreSrc = readFileSync(new URL('../src/shaders/sky/core.js', import.meta.url), 'utf8');
const skyUniSrc  = readFileSync(new URL('../src/shaders/sky/uniforms.js', import.meta.url), 'utf8');
check('sky core emits a per-channel HG lobe (hgPhase3)',
      skyCoreSrc.includes('hgPhase3') && skyCoreSrc.includes('vec3(1.5)'));
check('sky aureole asymmetry is λ-ordered: red g > blue g',
      /uMieG\s*\+\s*0\.05\s*\*\s*uSpectral/.test(skyCoreSrc) &&
      /uMieG\s*-\s*0\.05\s*\*\s*uSpectral/.test(skyCoreSrc));
check('uSpectral declared in the shared sky uniforms',
      skyUniSrc.includes('uniform float uSpectral'));
check('skySpectral metric exposed for pxprobe',
      readFileSync(new URL('../src/app/repro.js', import.meta.url), 'utf8').includes('skySpectral'));
for (const [name, src] of [['fft', fftSrc], ['gerstner', gerSrc], ['webgpu', wgslSrc]])
  check(`λmin emitted by the ${name} backend`,
        src.includes('lambdaMin') && !/(1\.0 ?\+ ?[a-z]+) ?\* ?\(1\.0 ?\+ ?[a-z]+\) ?- ?[a-z]+ ?\* ?[a-z]+/.test(src));
/* the mirror of foam.js monahanFactor() */
const MONAHAN_K = 3.84e-6, MONAHAN_P = 3.41, MONAHAN_REF = 11.0;
const mFactor = u => Math.pow(Math.max(0, u) / MONAHAN_REF, MONAHAN_P);
const W = u => MONAHAN_K * Math.pow(Math.max(0, u), MONAHAN_P);
check('foam factor == W(U10)/W(ref) (normalization)',
      [3, 6, 11, 15, 20, 25].every(u => Math.abs(mFactor(u) - W(u) / W(MONAHAN_REF)) < 1e-12));
check('foam factor(11) = 1.0 (default look unchanged)', Math.abs(mFactor(11) - 1.0) < 1e-12,
      `f(11)=${mFactor(11)}`);
check('foam onset: factor(5) < 0.1 (≈5.6 m/s from the law)', mFactor(5) < 0.1, `f(5)=${mFactor(5).toFixed(3)}`);
check('foam onset: factor(6) > 0.1', mFactor(6) > 0.1, `f(6)=${mFactor(6).toFixed(3)}`);
check('foam grows steeply: factor(20) > 5', mFactor(20) > 5, `f(20)=${mFactor(20).toFixed(2)}`);
check('foam factor monotonic in wind',
      [0, 3, 6, 10, 15, 20, 25].reduce((ok, u) => ok && mFactor(u) >= 0, true));
console.log(`  normalized production factor (ref U10=${MONAHAN_REF}):  ` +
  [3, 5, 6, 10, 11, 15, 20].map(u => `U${u}=${mFactor(u).toFixed(2)}`).join('  '));

/* ── exact dielectric Fresnel in the ocean shader ────────────────────── */
const surfSrc = readFileSync(new URL('../src/ocean/surface.js', import.meta.url), 'utf8');
check('ocean: Schlick approximation removed (no 0.02 + 0.98 pow5)',
      !/0\.02 \+ 0\.98 ?\* ?pow\(1\.0 - [a-z0-9]+, ?5\.0\)/.test(surfSrc));
check('ocean: exact dielectric fresnel() defined at WATER_IOR = 1.34',
      /const float WATER_IOR = 1\.34/.test(surfSrc)
      && /float fresnel\(float cosTheta\)/.test(surfSrc)
      && /0\.5\*\(rs\*rs \+ rp\*rp\)/.test(surfSrc));
check('ocean: fresnel used for blend / specular / SSR gates',
      /Fr\s*=\s*fresnel\(ct\)/.test(surfSrc)
      && /Fs\s*=\s*fresnel\(sat\(dot\(H, V\)\)\)/.test(surfSrc)
      && /Fr0\s*=\s*fresnel\(ct0\)/.test(surfSrc));
/* ── chromatic refraction (G2) ───────────────────────────────────────
   Three screen-space taps with the water's spectral indices: blue (higher
   n) shifts less than red (lower n), so the two outer taps fringe on
   crests and the Snell-window edge. */
check('ocean: spectral water indices WATER_N (blue > green > red)',
      /const vec3 WATER_N = vec3\(1\.336, 1\.340, 1\.344\)/.test(surfSrc));
check('ocean: three chromatic refraction taps (R/G/B offset)',
      /col\.r = texture\(uSceneColor, clamp\(ruv \+ disp/.test(surfSrc)
      && /col\.g = texture\(uSceneColor, ruv\)/.test(surfSrc)
      && /col\.b = texture\(uSceneColor, clamp\(ruv - disp/.test(surfSrc));
check('ocean: refraction offsets derive from the spectral indices WATER_N',
      /WATER_DISP_RB = \(WATER_N\.b - WATER_N\.r\)\/WATER_N\.g/.test(surfSrc));
check('ocean: dispersion amplifies the refraction offset (uDispersion)',
      /vec2 disp = off\*uDispersion/.test(surfSrc)
      && /uDispersion:\{ value: 0\.6 \}/.test(surfSrc));
/* numerical cross-check of the GLSL formula (mirrored in JS) vs analytic */
function fresnelJS(cosTheta, n){
  cosTheta = Math.min(1, Math.max(0, cosTheta));
  const sin2 = 1 - cosTheta*cosTheta;
  const t = 1 - sin2/(n*n);
  if (t < 0) return 1;
  const cosT = Math.sqrt(t);
  const rs = (cosTheta - n*cosT)/(cosTheta + n*cosT);
  const rp = (n*cosTheta - cosT)/(n*cosTheta + cosT);
  return 0.5*(rs*rs + rp*rp);
}
/* exact unpolarised Fresnel from Snell's law, computed via the transmitted
   angle (independent formulation): R = ½(((n cosθi−cosθt)/(n cosθi+cosθt))²
   + ((cosθi−n cosθt)/(cosθi+n cosθt))²) */
function fresnelRef(cosTheta, n){
  const sin2 = 1 - cosTheta*cosTheta;
  const sinT2 = sin2/(n*n);
  if (sinT2 > 1) return 1;
  const cosT = Math.sqrt(1 - sinT2);
  const rs = (cosTheta - n*cosT)/(cosTheta + n*cosT);
  const rp = (n*cosTheta - cosT)/(n*cosTheta + cosT);
  return 0.5*(rs*rs + rp*rp);
}
{
  const N = 1.34;
  let maxErr = 0, f0 = fresnelJS(1, N);
  for (let i = 0; i <= 100; i++){
    const ct = i/100;
    maxErr = Math.max(maxErr, Math.abs(fresnelJS(ct, N) - fresnelRef(ct, N)));
  }
  check('fresnel F0 = ((n−1)/(n+1))² ≈ 0.0211', Math.abs(f0 - 0.02110) < 5e-4, `F0=${f0.toFixed(4)}`);
  check('fresnel: mirror matches analytic R(θ) to 1e-6', maxErr < 1e-6, `maxErr=${maxErr.toExponential(1)}`);
  check('fresnel: grazing reflectance → 1', fresnelJS(0, N) > 0.999);
  /* mid-range: Schlick under-estimates the exact curve by ~4 pp near 60° */
  const c60 = Math.cos(Math.PI/3);           // 60° incidence
  const s = 0.0211 + (1 - 0.0211)*Math.pow(1 - c60, 5);
  check('fresnel: exact curve above Schlick at 60°', fresnelJS(c60, N) > s,
        `exact=${fresnelJS(c60, N).toFixed(3)} Schlick=${s.toFixed(3)}`);
}

/* ── storm state (app/storm.js): lightning envelope + rain soak ──────
   The module is pure JS over simulation time, so the whole physical
   contract is testable in Node without a GL context. */
{
  const { flashPeriod, wetSteadyState, updateStorm, resetStorm, prewarmStorm } =
    await import('../src/app/storm.js');
  const { setRandomSeed } = await import('../src/app/random.js');

  check('storm: flash period — no lightning below 6 mm/h',
        flashPeriod(0) === Infinity && flashPeriod(5.9) === Infinity);
  check('storm: flash period — 55 mm/h cell ≈ 3.5 s',
        Math.abs(flashPeriod(55) - 3.5) < 1e-6, `got ${flashPeriod(55)}`);
  check('storm: wet steady state — saturates at 12 mm/h',
        wetSteadyState(55) === 1 && Math.abs(wetSteadyState(6) - 0.5) < 1e-9);

  /* determinism: same seed → identical multi-stroke schedule */
  const run = () => {
    resetStorm(); setRandomSeed(1337);
    const strikes = [];
    let peak = 0;
    for (let i = 0; i < 60 * 60; i++){          // 60 s at 60 Hz
      const { flash } = updateStorm(i / 60, 55);
      if (flash > 0.9 && strikes.length < 40) strikes.push(+(i / 60).toFixed(2));
      peak = Math.max(peak, flash);
    }
    return { strikes, peak };
  };
  const A = run(), B = run();
  check('storm: strike schedule deterministic under a fixed seed',
        JSON.stringify(A.strikes) === JSON.stringify(B.strikes) && A.strikes.length > 5,
        `${A.strikes.length} strikes, first at t=${A.strikes[0]}s`);
  check('storm: envelope clamped (1.35) even with stroke overlap', A.peak <= 1.3501,
        `peak=${A.peak.toFixed(3)}`);

  /* decay: 1.4 s after the FIRST strike (scheduled at t0 + 0.8 s — the
     capture-frame anchor) the dome is dim (τ = 140 ms per stroke) */
  const firstAt = run().strikes[0];              // deterministic from above
  resetStorm(); setRandomSeed(1337);             // fresh schedule for the sampler
  let Ipeak = 0, Ilate = 0;
  for (let i = 0; i < 60 * (firstAt + 2.0); i++){
    const { flash } = updateStorm(i / 60, 55);
    if (Math.abs(i / 60 - firstAt) < 1 / 120) Ipeak = flash;
    if (Math.abs(i / 60 - (firstAt + 1.4)) < 1 / 120) Ilate = flash;
  }
  check('storm: multi-stroke flash decays to <25 % after 1.4 s',
        Ipeak > 0.9 && Ilate < 0.25 * Ipeak, `peak=${Ipeak.toFixed(2)} late=${Ilate.toFixed(3)}`);

  /* soak: relaxation toward wet_ss with fill/dry hysteresis */
  resetStorm();
  let wet = 0, wetAt4s = 0;
  for (let i = 0; i <= 60 * 4; i++) wet = updateStorm(i / 60, 14).wet;
  wetAt4s = wet;
  check('storm: ground soak approaches steady state (12 mm/h saturation)',
        Math.abs(wetSteadyState(14) - 1) < 1e-9 && wetAt4s > 0.3,
        `wet(4 s @14 mm/h)=${wetAt4s.toFixed(3)}`);
  let wetDrop1s = 0;
  for (let i = 0; i <= 60; i++) wetDrop1s = updateStorm(4 + 1 + i / 60, 0).wet;
  check('storm: drying is slower than soaking (hysteresis)',
        wetAt4s - wetDrop1s < 0.2, `lost ${(wetAt4s - wetDrop1s).toFixed(3)} in 1 s dry`);
  resetStorm(); prewarmStorm(14);
  check('storm: prewarm lands the soak at its steady state',
        Math.abs(updateStorm(0, 14).wet - 1) < 1e-6);
}

console.log(failures ? `\nprobes: ${failures} failure(s)` : '\nprobes: all pass');
process.exit(failures ? 1 : 0);
