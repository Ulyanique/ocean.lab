#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   HYDROSTATICS VALIDATION — CPU mirror of shaders/hydro.js
   ══════════════════════════════════════════════════════════════════════
   The GPU flotation model runs in a vertex shader, so it cannot be probed
   pixel-by-pixel. This is the numeric twin: the same waterplane
   integration and the same heave RAO, evaluated against monochromatic
   waves where the closed-form seakeeping answer is known.

   Asserted against textbook results (Lloyd, *Seakeeping*; USNA EN400 ch.8):

   1. LONG-WAVE LIMIT.  λ/L → ∞ ⇒ heave RAO → 1 and pitch → the wave
      slope: "the ship will behave as a cork moving with the wave surface"
      (ScienceDirect, Load and Global Response of Ships, §4.3.1).
   2. SHORT-WAVE LIMIT.  λ ≪ L ⇒ response → 0. Crest and trough cancel
      inside the waterplane (the Smith effect). Also: the Simpson
      quadrature must NOT alias — a 4 m wave under the 15.5 m hull must
      read ≈ 0.03, not the 0.97 that corner-only sampling produced.
   3. MONOTONICITY.  Response decreases as λ/L decreases (below resonance).
   4. SIZE SEPARATION.  At one wavelength a 1.35 m buoy must respond far
      more than a 15.5 m hull — the property the old point-sampling model
      could not express at all, since it gave both bodies RAO ≡ 1.
   5. ENCOUNTER FREQUENCY with direction.  ω_enc = |ω − k·U·cos μ|: head
      seas raise it, following seas lower it, beam seas leave ω_enc = ω.
      The direction term is this branch's extension of the adopted model
      (the first hydro revision used a bare |ω − k·U| with no μ).
   6. NATURAL PERIOD from real geometry: ω_n = sqrt(g/(draft·(1+Ca))).

   Usage: node tools/hydro-numeric.mjs
   ══════════════════════════════════════════════════════════════════════ */

const G = 9.81;
let pass = 0, fail = 0;
function check(name, ok, detail){
  if (ok){ pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? '  — ' + detail : ''}`); }
}

/* ── mirrors of the GLSL functions ──────────────────────────────────── */
function hydroRAO(r, zeta){
  /* base-excitation (seismic) transfer function — see shaders/hydro.js */
  const a = 1 - r*r, b = 2*zeta*r;
  return Math.sqrt((1 + b*b)/Math.max(a*a + b*b, 1e-4));
}

/* Analytic monochromatic wave so the waterplane integral has a known
   answer: eta(x) = amp*cos(k*x - phase). */
function waveAt(x, k, amp, phase){ return amp*Math.cos(k*x - phase); }

/* CPU twin of hydroFloat for a head-on wave travelling along the hull
   axis. Returns the heave amplitude ratio and the trim gradient.
   cosMu is dot(fwd, waveDir) as computed in the shader. */
function floatBody({ halfL, halfB, draft, speed, cosMu, Ca, zeta, lambda, amp, phase }){
  const kw = 2*Math.PI/lambda;
  /* Simpson quadrature over the waterplane, mirroring the GLSL exactly.
     The wave travels along the hull axis, so the beam axis samples one
     constant phase. */
  const NQ = 8;
  let sumF = 0, wSum = 0;
  for (let i = -NQ; i <= NQ; i++){
    const u = i/NQ;
    const w = (i === -NQ || i === NQ) ? 1 : (((i + NQ) % 2 === 1) ? 4 : 2);
    sumF += w*waveAt(halfL*u, kw, amp, phase); wSum += w;
  }
  const etaC = waveAt(0, kw, amp, phase);
  const etaF = waveAt( halfL, kw, amp, phase);
  const etaA = waveAt(-halfL, kw, amp, phase);
  /* multiplicative combination (mirrors the GLSL): the beam axis lies
     along the crest here, so its mean is exactly etaC and contributes a
     unit factor. */
  const mF = sumF/wSum, mS = etaC;
  const invC = 1/(Math.sign(etaC)*Math.max(Math.abs(etaC), 1e-3));
  const etaBar = etaC*(mF*invC)*(mS*invC);

  /* invert sinc to recover the encountered wavenumber (mirrors the GLSL) */
  const q = Math.min(1, Math.max(0, Math.abs(etaBar)/Math.max(Math.abs(etaC), 1e-3)));
  let lo = 0, hi = Math.PI;
  for (let it = 0; it < 12; it++){
    const mid = 0.5*(lo + hi);
    const sc = mid < 1e-4 ? 1 : Math.sin(mid)/mid;
    if (sc > q) lo = mid; else hi = mid;
  }
  const x = 0.5*(lo + hi);
  let k = x/Math.max(halfL, 0.05);
  k = Math.min(2*Math.PI/0.5, Math.max(2*Math.PI/2000, k));

  const om  = Math.sqrt(G*k);
  const omE = Math.abs(om - k*speed*cosMu);        // direction-aware (note 5)
  const omN = Math.sqrt(G/Math.max(draft*(1 + Ca), 0.05));
  const rao = hydroRAO(omE/Math.max(omN, 1e-3), zeta);

  return {
    heave: etaBar*rao,
    trim: ((etaF - etaA)/(2*halfL))*rao,
    rao, omE, omN, k
  };
}

/* Peak |heave| over a full wave cycle, normalised by the wave amplitude:
   this is the response amplitude operator as it is actually defined. */
function heaveRAO(body){
  let peak = 0;
  for (let i = 0; i < 720; i++){
    const r = floatBody({ ...body, phase: i*Math.PI/360 });
    peak = Math.max(peak, Math.abs(r.heave));
  }
  return peak/body.amp;
}

const YACHT = { halfL: 15.5/2, halfB: 4.6/2, draft: 1.2, speed: 0, cosMu: 1, Ca: 0.5, zeta: 0.20, amp: 1.0 };
const BUOY  = { halfL: 1.35,   halfB: 1.35,  draft: 0.68, speed: 0, cosMu: 1, Ca: 0.5, zeta: 0.16, amp: 1.0 };

console.log('── 1. long-wave limit: the hull rides the swell like a cork');
const longSwell = heaveRAO({ ...YACHT, lambda: 400 });
check('yacht heave RAO → 1 for λ/L ≈ 26', Math.abs(longSwell - 1) < 0.06,
      `RAO = ${longSwell.toFixed(4)}`);

console.log('── 2. short-wave limit: the waterplane cancels the chop');
const chop = heaveRAO({ ...YACHT, lambda: 4 });
check('yacht heave RAO ≪ 1 for λ/L ≈ 0.26', chop < 0.25, `RAO = ${chop.toFixed(4)}`);
check('short-wave response is far below the long-wave one',
      chop < longSwell*0.3, `${chop.toFixed(4)} vs ${longSwell.toFixed(4)}`);
/* The quadrature-aliasing regression: corner-only sampling read 0.970 for a
   4 m wave under the hull; Simpson's 17 stations must approach the exact
   sinc answer (~0.031 at the centre phase). */
const aliased = Math.abs(floatBody({ ...YACHT, lambda: 4, phase: 0 }).heave);
check('4 m wave under the hull is NOT aliased by the quadrature',
      aliased < 0.1, `|heave| = ${aliased.toFixed(4)} (corner sampling gave 0.970)`);

console.log('── 3. monotonic roll-off with decreasing λ/L');
const lams = [400, 200, 100, 50, 25, 12, 6];
const sweep = lams.map(l => heaveRAO({ ...YACHT, lambda: l }));
const label = lams.map((l, i) => `${l}m:${sweep[i].toFixed(3)}`).join(' → ');
check('RAO never exceeds ~1.1 (no runaway resonance)',
      Math.max(...sweep) < 1.1, label);
check('RAO decays overall as the wave shortens',
      sweep[sweep.length - 1] < sweep[0]*0.35, label);
const tail = sweep.slice(3);        // 50 m and shorter
let strict = true;
for (let i = 1; i < tail.length; i++) if (tail[i] >= tail[i-1]) strict = false;
check('below resonance the roll-off is strictly monotonic', strict, label);

console.log('── 4. size separation at one sea state (λ = 8 m wind chop)');
const yachtChop = heaveRAO({ ...YACHT, lambda: 8 });
const buoyChop  = heaveRAO({ ...BUOY,  lambda: 8 });
check('buoy follows the chop far more than the yacht', buoyChop > yachtChop*2.5,
      `buoy ${buoyChop.toFixed(3)} vs yacht ${yachtChop.toFixed(3)}`);
check('buoy still near-unity in 8 m waves (λ/D ≈ 3)', buoyChop > 0.55,
      `RAO = ${buoyChop.toFixed(3)}`);

console.log('── 5. encounter frequency shifts with wave direction (cos μ)');
/* Evaluate ω_enc directly from the model's own recovered wavenumber at the
   phase where the waterplane mean is largest.  Speed > 0 runs INTO the
   waves when cos μ < 0 (head seas). */
const lam = 60;
function encAt(speed, cosMu){
  let best = null, peak = -1;
  for (let i = 0; i < 360; i++){
    const r = floatBody({ ...YACHT, lambda: lam, speed, cosMu, phase: i*Math.PI/180 });
    if (Math.abs(r.heave) > peak){ peak = Math.abs(r.heave); best = r; }
  }
  return best;
}
const still = encAt(0, 1);
const head  = encAt(8, -1);    // boat drives into the waves: cos μ = −1
const foll  = encAt(8, +1);    // boat rides with the waves:  cos μ = +1
const beam  = encAt(8, 0);     // waves on the beam:            cos μ = 0
check('head seas raise ω_enc above the still-water value', head.omE > still.omE,
      `${head.omE.toFixed(4)} > ${still.omE.toFixed(4)}`);
check('following seas lower ω_enc', foll.omE < still.omE,
      `${foll.omE.toFixed(4)} < ${still.omE.toFixed(4)}`);
check('beam seas leave ω_enc = ω', Math.abs(beam.omE - still.omE) < 1e-6,
      `${beam.omE.toFixed(4)} ≈ ${still.omE.toFixed(4)}`);
check('head and following are symmetric around ω',
      Math.abs((head.omE + foll.omE)/2 - still.omE) < still.omE*0.15,
      `head ${head.omE.toFixed(4)}, foll ${foll.omE.toFixed(4)}, still ${still.omE.toFixed(4)}`);

console.log('── 6. natural period from real geometry');
const Tn = 2*Math.PI/Math.sqrt(G/(YACHT.draft*(1 + YACHT.Ca)));
check('yacht heave natural period is a plausible 2-3 s', Tn > 2 && Tn < 3,
      `T_n = ${Tn.toFixed(2)} s`);
const TnB = 2*Math.PI/Math.sqrt(G/(BUOY.draft*(1 + BUOY.Ca)));
check('buoy heave natural period is shorter than the yacht’s', TnB < Tn,
      `${TnB.toFixed(2)} s < ${Tn.toFixed(2)} s`);

console.log(`\n${pass + fail} checks, ${fail ? fail + ' FAILURE(S)' : 'all pass'}`);
process.exitCode = fail ? 1 : 0;
