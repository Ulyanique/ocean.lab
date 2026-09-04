#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   PRECIPITATION MICROPHYSICS CHECK — src/app/precip.js against literature
   ─────────────────────────────────────────────────────────────────────
   Each check quotes the published number it tests against.  The module is
   the single source of every rain/snow quantity the renderer uses, so a
   mistyped constant here would silently miscalibrate the streak pool, the
   ripple rings, the aerial perspective, the specular roughness AND the
   audio at once — the closure test (§1) is designed to catch exactly that.

   Usage: node tools/precip-check.mjs        (part of `npm test`)
   ══════════════════════════════════════════════════════════════════════ */
import {
  gamma, mpLambda, terminalVelocity, rainRateFromDSD, dropFlux, V_TERMINAL_MAX,
  liquidWaterContent, meanFallSpeed, rainExtinction, snowExtinction,
  visibility, ringWaveMSS, coxMunkMSS, rainEddyViscosity, rainDampingFactor,
  beaufort, precipSummary, MP_N0, KOSCHMIEDER, snowFraction, rainClassOf
} from '../src/app/precip.js';
import { rainVisibility } from '../src/ocean/weather.js';

let n = 0, fail = 0;
function check(name, ok, detail = ''){
  n++;
  if (ok) console.log('  ok  ' + name + (detail ? '  (' + detail + ')' : ''));
  else { fail++; console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}
const near = (a, b, rel) => Math.abs(a - b) <= rel * Math.abs(b);

console.log('── 1. DSD self-consistency (Marshall–Palmer × Atlas–Ulbrich)');
check('Γ(5) = 4! = 24', near(gamma(5), 24, 1e-9), gamma(5).toFixed(9));
check('Γ(½)² = π', near(gamma(0.5) ** 2, Math.PI, 1e-9));
check('N0 = 8000 m⁻³ mm⁻¹ (Marshall & Palmer 1948)', MP_N0 === 8000);
check('Λ(1 mm/h) = 4.1 mm⁻¹ → mean drop 0.24 mm', near(mpLambda(1), 4.1, 1e-9));
check('Λ(100 mm/h) = 1.56 mm⁻¹ → mean drop 0.64 mm (Λ = 4.1·R^−0.21)',
      near(mpLambda(100), 4.1 * Math.pow(100, -0.21), 1e-9), mpLambda(100).toFixed(3));
check('v(1 mm) = 3.78 m/s, v(3 mm) = 7.9 m/s (Gunn & Kinzer fit)',
      near(terminalVelocity(1), 3.778, 1e-6) && near(terminalVelocity(3), 7.88, 0.01),
      terminalVelocity(3).toFixed(2));
/* The Atlas-Ulbrich power law is a FIT over 0.5-5 mm and is unbounded: at
   5 mm it returns 11.1 m/s and at the 6 mm break-up clamp 12.5 m/s, both
   above the 9.65 m/s asymptote Gunn & Kinzer actually measured. No raindrop
   falls that fast; the fit must be capped, not extrapolated. */
check('fall speed never exceeds the measured 9.65 m/s asymptote',
      [5, 5.5, 6, 8, 20].every(d => terminalVelocity(d) <= V_TERMINAL_MAX + 1e-9),
      'v(6mm) = ' + terminalVelocity(6).toFixed(2) + ' m/s');
check('the cap does not disturb the fitted 0.5-4 mm range',
      near(terminalVelocity(0.5), 3.778*Math.pow(0.5, 0.67), 1e-9) &&
      near(terminalVelocity(4), 3.778*Math.pow(4, 0.67), 1e-9));
check('fall speed is monotonic and non-negative',
      [0, 0.5, 1, 2, 3, 4, 5, 6].every((d, i, a) =>
        i === 0 || terminalVelocity(d) >= terminalVelocity(a[i-1])));
/* the closure: R recomputed from ∫D³vN dD must reproduce the input R.
   Uijlenhoet (2001, HESS 5:615) shows the M–P/A–U pair is NOT exactly
   self-consistent — the classic fits over-estimate R by ~8–16 % (his
   consistent set uses Λ = 4.23·R^−0.214).  Measured here: +16 % @1,
   +12 % @5, +11 % @10, +7 % @50, +6 % @100 mm/h — a positive bias that
   shrinks with rate, exactly the published shape.  Gate at 20 %: what
   this guards is a typo in an exponent (which changes R' by ×2–×10),
   not the last few percent. */
for (const R of [0.5, 1, 5, 10, 25, 50, 100, 200]){
  const Rp = rainRateFromDSD(R);
  check(`closure R=${R} mm/h → DSD gives ${Rp.toFixed(2)} mm/h (${(100 * (Rp / R - 1)).toFixed(0)} %, gate ±20 %)`, near(Rp, R, 0.20));
}
check('closure bias is positive and shrinks with rate (Uijlenhoet 2001 shape)',
      rainRateFromDSD(1) / 1 > rainRateFromDSD(10) / 10 && rainRateFromDSD(10) / 10 > rainRateFromDSD(100) / 100 && rainRateFromDSD(100) > 100);

console.log('── 2. Liquid water content and fall speed');
/* Classic table (Battan 1973; Pruppacher & Klett ch. 2): LWC ≈ 0.09 g/m³
   at 1 mm/h, ~0.6 at 10, ~2.4 at 50, ~4 at 100; LWC = 0.089·R^0.84 for M–P. */
check('LWC(1) ≈ 0.089 g/m³', near(liquidWaterContent(1), 0.089, 0.03), liquidWaterContent(1).toFixed(3));
check('LWC(10) ≈ 0.62 g/m³', near(liquidWaterContent(10), 0.615, 0.05), liquidWaterContent(10).toFixed(3));
check('LWC(100) ≈ 4.3 g/m³', near(liquidWaterContent(100), 4.25, 0.05), liquidWaterContent(100).toFixed(2));
check('LWC ∝ R^0.84 (M–P exponent)',
      near(Math.log(liquidWaterContent(100) / liquidWaterContent(1)) / Math.log(100), 0.84, 0.01));
check('mass-weighted fall speed rises with rate: 3.6 → 6.3 → 6.9 m/s (1 → 50 → 100 mm/h)',
      meanFallSpeed(1) < meanFallSpeed(50) && meanFallSpeed(50) < meanFallSpeed(100)
      && near(meanFallSpeed(1), 3.6, 0.05) && near(meanFallSpeed(50), 6.3, 0.05),
      [1, 50, 100].map(R => meanFallSpeed(R).toFixed(2)).join(' / '));
check('drop number flux grows sub-linearly: ×4 for R ×50 (drops get bigger, not just more)',
      dropFlux(50, 0) / dropFlux(1, 0) > 3 && dropFlux(50, 0) / dropFlux(1, 0) < 6,
      (dropFlux(50, 0) / dropFlux(1, 0)).toFixed(2));
check('visible flux (D ≥ 0.8 mm): ~280 m⁻² s⁻¹ at 1 mm/h, ~4 800 at 50 mm/h',
      near(dropFlux(1, 0.8), 284, 0.1) && near(dropFlux(50, 0.8), 4780, 0.1),
      dropFlux(1, 0.8).toFixed(0) + ' / ' + dropFlux(50, 0.8).toFixed(0));
check('visible flux is monotone in R', [0.5, 1, 2, 5, 10, 20, 50, 100].every((R, i, a) => i === 0 || dropFlux(R, 0.8) > dropFlux(a[i - 1], 0.8)));
check('ring-capable flux (D ≥ 2 mm) is 1–2 orders below the visible flux',
      dropFlux(10, 2) / dropFlux(10, 0.8) > 0.02 && dropFlux(10, 2) / dropFlux(10, 0.8) < 0.2,
      (dropFlux(10, 2) / dropFlux(10, 0.8)).toFixed(3));

console.log('── 3. Visibility (Koschmieder 2 % threshold, Q_ext = 2)');
check('Koschmieder constant 3.912 = ln(50)', near(KOSCHMIEDER, Math.log(50), 1e-3));
/* Classic rain visibility: ~10 km light rain (1 mm/h), 2–4 km moderate
   (5–10), ~1 km heavy (50), a few hundred m in a cloudburst (WMO No. 8). */
check('vis(1 mm/h) ≈ 10 km', near(visibility(rainExtinction(1)), 10700, 0.15), visibility(rainExtinction(1)).toFixed(0) + ' m');
check('vis(10 mm/h) ≈ 2.5 km', near(visibility(rainExtinction(10)), 2500, 0.15), visibility(rainExtinction(10)).toFixed(0) + ' m');
check('vis(50 mm/h) ≈ 0.9 km', near(visibility(rainExtinction(50)), 900, 0.15), visibility(rainExtinction(50)).toFixed(0) + ' m');
check('vis(200 mm/h) < 500 m (cloudburst)', visibility(rainExtinction(200)) < 500, visibility(rainExtinction(200)).toFixed(0) + ' m');
check('rain extinction ∝ R^0.63 (β = πN0/Λ³, Λ ∝ R^−0.21)',
      near(Math.log(rainExtinction(100) / rainExtinction(1)) / Math.log(100), 0.63, 0.01));
/* cross-check against the merged ocean/weather.js operational form
   V = 1.1·R^−0.63 km (Кассиопея): the DSD integral and the empirical fit
   must agree — two independent routes to one number */
for (const R of [1, 10, 50]){
  const vDSD = visibility(rainExtinction(R)) / 1000, vOp = rainVisibility(R);
  check(`DSD visibility agrees with the operational 1.1·R^−0.63 fit at ${R} mm/h (±25 %)`, near(vDSD, vOp, 0.25),
        vDSD.toFixed(2) + ' vs ' + vOp.toFixed(2) + ' km');
}
check('zero rain → zero extinction, infinite visibility', rainExtinction(0) === 0 && visibility(0) === Infinity);
/* Rasmussen et al. 1999: dry snow 2 mm/h → 0.3–0.6 km; wet/rimed ×4 */
check('dry snow 2 mm/h → vis ≈ 0.63 km (Rasmussen 1999: 0.3–0.6 km dry)',
      near(visibility(snowExtinction(2)), 630, 0.05), visibility(snowExtinction(2)).toFixed(0) + ' m');
check('wet snow is 4× more transparent than dry at the same rate',
      near(snowExtinction(2) / snowExtinction(2, 1), 4, 1e-6));
check('snow cuts visibility 5–15× more than rain of the same liquid rate',
      rainExtinction(2) * 5 < snowExtinction(2) && snowExtinction(2) < rainExtinction(2) * 15,
      (snowExtinction(2) / rainExtinction(2)).toFixed(1) + '×');

console.log('── 4. Rain on the sea surface');
check('ring-wave mss anchor: 0.012 at 50 mm/h', near(ringWaveMSS(50), 0.012, 1e-9));
check('ring mss is linear in R (Bliven 1997: variance ×9 for rate ×8)', near(ringWaveMSS(100) / ringWaveMSS(10), 10, 1e-6));
check('Cox–Munk clean mss(5 m/s) = 0.0286; 50 mm/h adds ~40 %',
      near(coxMunkMSS(5), 0.0286, 1e-6) && near(ringWaveMSS(50) / coxMunkMSS(5), 0.42, 0.02));
check('eddy viscosity 0.3 cm²/s at 300 mm/h (Tsimplis 1992)', near(rainEddyViscosity(300), 0.3e-4, 1e-9));
const dShort = rainDampingFactor(50, 63, 8), dMid = rainDampingFactor(50, 25, 8), dLong = rainDampingFactor(50, 6.28, 8);
check('rain damps 10 cm waves more than 25 cm more than 1 m (Tsimplis: <25 cm most affected)',
      dShort < dMid && dMid < dLong && dLong > 0.95, [dShort, dMid, dLong].map(x => x.toFixed(3)).join(' < '));
check('no rain → damping factor exactly 1', rainDampingFactor(0, 25, 8) === 1);
check('heavier rain damps more (300 mm/h vs 50 mm/h at 25 cm)', rainDampingFactor(300, 25, 8) < dMid);
check('damping factor stays in (0, 1]', [1, 10, 100, 300].every(R => [3, 30, 300].every(k => { const f = rainDampingFactor(R, k, 8); return f > 0 && f <= 1; })));

console.log('── 5. Classification');
check('WMO rain classes: 0.3 drizzle, 1 light, 5 moderate, 20 heavy, 60 violent',
      rainClassOf(0.3) === 'drizzle' && rainClassOf(1) === 'light' && rainClassOf(5) === 'moderate'
      && rainClassOf(20) === 'heavy' && rainClassOf(60) === 'violent' && rainClassOf(0) === 'none');
check('snow fraction: +5 °C → rain, −2 °C → snow, +1.2 °C → 50 % (Dai 2008)',
      snowFraction(5) < 0.02 && snowFraction(-2) > 0.97 && near(snowFraction(1.2), 0.5, 1e-9),
      [5, 1.2, -2].map(t => snowFraction(t).toFixed(3)).join(' / '));
check('Beaufort (WMO limits): 0.2 → 0, 5 → 3, 11 → 6, 24.4 → 9, 33 → 12',
      beaufort(0.2) === 0 && beaufort(5) === 3 && beaufort(11) === 6 && beaufort(24.4) === 9 && beaufort(33) === 12);
const s = precipSummary(20);
check('summary is finite for a 20 mm/h shaft', Object.values(s).every(v => typeof v !== 'number' || Number.isFinite(v)));

console.log(`${n} checks, ${fail ? fail + ' FAILURE(S)' : 'all pass'}`);
process.exit(fail ? 1 : 0);
