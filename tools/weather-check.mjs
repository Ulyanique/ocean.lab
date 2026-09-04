#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   WEATHER PHYSICS VALIDATION
   ══════════════════════════════════════════════════════════════════════
   Asserts that src/ocean/weather.js reproduces published meteorology, not
   a curve that merely looks plausible.

   References:
     Hasselmann et al. (1973), JONSWAP — fetch-limited growth law, as
       tabulated in the USACE Coastal Engineering Manual, Part II-1.
     Pierson & Moskowitz (1964) — fully-developed sea limit.
     WMO / Beaufort scale — wind limits and probable wave heights.
     Monahan & Muir (1984) — whitecap fraction W = 3.84e-6·U10^3.41.
     Marshall & Palmer (1948) — raindrop size distribution.
     Gunn & Kinzer (1949), via Atlas et al. (1973) — drop terminal speed.

   The central claim under test: wave height is a CONSEQUENCE of wind and
   fetch, not an independent slider. A 24 m/s storm cannot produce 0.6 m
   waves, and a 3 m/s breeze cannot produce 8 m waves, at any fetch.

   Usage: node tools/weather-check.mjs
   ══════════════════════════════════════════════════════════════════════ */
import {
  BEAUFORT, beaufort, significantHeight, peakPeriod, whitecapFraction,
  medianDropDiameter, dropFallSpeed, rainVisibility, deriveWeather, PM_ENERGY,
  whitecapFractionRaw, MONAHAN_VALID_MAX, WHITECAP_CEILING,
  rainVisibilityFromDSD, RAIN_VIS_K
} from '../src/ocean/weather.js';

let pass = 0, fail = 0;
function check(name, ok, detail){
  if (ok){ pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? '  — ' + detail : ''}`); }
}

console.log('── 1. Beaufort classification matches the WMO wind limits');
check('0.3 m/s is calm (force 0)', beaufort(0.3).n === 0);
check('5.0 m/s is a gentle breeze (force 3)', beaufort(5.0).n === 3, 'got ' + beaufort(5.0).n);
check('12.0 m/s is a strong breeze (force 6)', beaufort(12.0).n === 6, 'got ' + beaufort(12.0).n);
check('23.0 m/s is a storm (force 9)', beaufort(23.0).n === 9, 'got ' + beaufort(23.0).n);
check('40 m/s is a hurricane (force 12)', beaufort(40).n === 12, 'got ' + beaufort(40).n);
check('the scale is monotonic in wind speed', BEAUFORT.every((b, i) =>
  i === 0 || b.max > BEAUFORT[i-1].max));

console.log('── 2. derived Hs tracks the published Beaufort wave heights');
/* Open-ocean fetch. The published "probable wave height" column assumes a
   well-developed open sea, so compare at a fetch where the growth law has
   substantially matured but is not yet at the PM ceiling for every force. */
const OCEAN_FETCH = 500;
const cases = [
  [4.5, 0.2], [7.3, 0.6], [9.3, 1.9], [12.3, 2.9],
  [15.5, 4.1], [18.9, 5.5], [22.6, 7.0], [26.4, 8.8]
];
let within = 0;
for (const [u, published] of cases){
  const hs = significantHeight(u, OCEAN_FETCH);
  /* Factor-of-two agreement across the whole scale is the honest bar: the
     published column is a rounded seafarer's guide, not a measurement, and
     real Hs at a given wind varies with fetch, duration and swell. */
  if (hs > published*0.5 && hs < published*2.0 + 0.35) within++;
}
check('every Beaufort force lands within a factor of 2 of the table',
      within === cases.length, `${within}/${cases.length}`);
check('Hs rises monotonically with wind at fixed fetch',
      cases.every((c, i) => i === 0 ||
        significantHeight(c[0], OCEAN_FETCH) > significantHeight(cases[i-1][0], OCEAN_FETCH)));

console.log('── 3. fetch limitation is real, and saturates at the PM ceiling');
const u = 20;
const hsBay = significantHeight(u, 10);
const hsCoast = significantHeight(u, 200);
const hsOcean = significantHeight(u, 2000);
const hsInfinite = significantHeight(u, 1e7);
check('a gale in a 10 km bay raises far smaller seas than in open ocean',
      hsBay < hsOcean*0.3, `${hsBay.toFixed(2)} m vs ${hsOcean.toFixed(2)} m`);
check('Hs grows with fetch', hsBay < hsCoast && hsCoast < hsOcean,
      `${hsBay.toFixed(2)} < ${hsCoast.toFixed(2)} < ${hsOcean.toFixed(2)}`);
check('growth saturates: unlimited fetch adds nothing past the PM limit',
      Math.abs(hsOcean - hsInfinite)/hsInfinite < 0.02,
      `${hsOcean.toFixed(3)} vs ${hsInfinite.toFixed(3)}`);
check('the PM ceiling is the published 3.64e-3', Math.abs(PM_ENERGY - 3.64e-3) < 1e-9);
check('deriveWeather reports the fully-developed flag correctly',
      deriveWeather({ u10: u, fetchKm: 1e6 }).fullyDeveloped === true &&
      deriveWeather({ u10: u, fetchKm: 5 }).fullyDeveloped === false);

console.log('── 4. peak period behaves like a real wind sea');
const tpShort = peakPeriod(15, 20), tpLong = peakPeriod(15, 2000);
check('longer fetch gives longer waves', tpLong > tpShort,
      `${tpShort.toFixed(1)} s → ${tpLong.toFixed(1)} s`);
check('stronger wind gives longer waves at fixed fetch',
      peakPeriod(25, 500) > peakPeriod(8, 500),
      `${peakPeriod(8,500).toFixed(1)} s → ${peakPeriod(25,500).toFixed(1)} s`);
/* An open-ocean gale runs ~10-14 s; a small lake chop runs 2-4 s. */
check('open-ocean gale peak period is 8-16 s',
      peakPeriod(20, 2000) > 8 && peakPeriod(20, 2000) < 16,
      `${peakPeriod(20, 2000).toFixed(1)} s`);
check('short-fetch chop is a few seconds',
      peakPeriod(10, 5) < 4, `${peakPeriod(10, 5).toFixed(1)} s`);

console.log('── 5. whitecaps follow Monahan & Muir (1984)');
check('W(11 m/s) ≈ 0.0097 (the calibration reference)',
      Math.abs(whitecapFraction(11) - 3.84e-6*Math.pow(11, 3.41)) < 1e-12);
check('calm water has essentially no whitecaps', whitecapFraction(2) < 1e-4,
      whitecapFraction(2).toExponential(2));
/* The published power law is only fitted to ~4-20 m/s; extrapolated it
   predicts 22% at 25 m/s and 42% at 30 m/s, against observed saturation
   near 10-15%. weather.js therefore rolls it onto a ceiling above the
   fitted range while leaving the fitted range itself untouched. */
check('inside the fitted range the law is used verbatim',
      Math.abs(whitecapFraction(15) - whitecapFractionRaw(15)) < 1e-12 &&
      Math.abs(whitecapFraction(11) - whitecapFractionRaw(11)) < 1e-12);
check('the roll-off is continuous at the edge of the fit',
      Math.abs(whitecapFraction(MONAHAN_VALID_MAX) -
               whitecapFractionRaw(MONAHAN_VALID_MAX)) < 1e-9);
check('storm coverage stays within observed saturation, not the extrapolation',
      whitecapFraction(25) > 0.10 && whitecapFraction(25) < WHITECAP_CEILING,
      (whitecapFraction(25)*100).toFixed(1) + '% (raw law would give '
      + (whitecapFractionRaw(25)*100).toFixed(1) + '%)');
check('even a hurricane never exceeds the ceiling',
      whitecapFraction(45) < WHITECAP_CEILING,
      (whitecapFraction(45)*100).toFixed(1) + '%');
check('coverage still rises monotonically through the storm range',
      whitecapFraction(30) > whitecapFraction(25) &&
      whitecapFraction(25) > whitecapFraction(20));
check('coverage rises steeply (cubic-ish) with wind',
      whitecapFraction(22)/whitecapFraction(11) > 8,
      (whitecapFraction(22)/whitecapFraction(11)).toFixed(1) + '×');

console.log('── 6. rain: Marshall-Palmer drops and Gunn-Kinzer fall speeds');
const d1 = medianDropDiameter(1), d50 = medianDropDiameter(50);
check('drizzle drops are smaller than downpour drops', d1 < d50,
      `${d1.toFixed(2)} mm < ${d50.toFixed(2)} mm`);
check('median diameter stays in the physical 0.5-3 mm band',
      d1 > 0.5 && d50 < 3.0, `${d1.toFixed(2)}…${d50.toFixed(2)} mm`);
/* Gunn & Kinzer: a 1 mm drop falls ~4 m/s, a 3 mm drop ~8 m/s, and the
   curve saturates near 9.65 m/s for very large drops. */
check('1 mm drop falls at ~4 m/s', Math.abs(dropFallSpeed(1) - 4.0) < 0.6,
      dropFallSpeed(1).toFixed(2) + ' m/s');
check('3 mm drop falls at ~8 m/s', Math.abs(dropFallSpeed(3) - 8.0) < 0.7,
      dropFallSpeed(3).toFixed(2) + ' m/s');
check('fall speed saturates below 9.65 m/s', dropFallSpeed(20) < 9.65,
      dropFallSpeed(20).toFixed(2) + ' m/s');
check('rain momentum grows faster than linearly in rate (bigger AND faster drops)',
      deriveWeather({ rain: 20 }).rainMomentum > 2*deriveWeather({ rain: 10 }).rainMomentum,
      `${deriveWeather({rain:10}).rainMomentum.toFixed(3)} → ${deriveWeather({rain:20}).rainMomentum.toFixed(3)}`);

console.log('── 7. visibility responds to rain and wind');
check('heavy rain cuts visibility below light rain',
      rainVisibility(50) < rainVisibility(1),
      `${rainVisibility(50).toFixed(2)} km < ${rainVisibility(1).toFixed(2)} km`);
/* The closed form must agree with the distribution it is derived from.
   A loose ">50 m" bound previously let a factor-of-TEN error ship: the
   constant was 1.1 instead of 10.7, putting light rain at fog visibility.
   Cross-check both routes at every rate instead. */
let dsdAgrees = true, worst = 0;
for (const R of [0.5, 1, 2, 5, 10, 25, 50, 100]){
  const closed = rainVisibility(R), numeric = rainVisibilityFromDSD(R);
  const err = Math.abs(closed - numeric)/numeric;
  worst = Math.max(worst, err);
  if (err > 0.05) dsdAgrees = false;
}
check('closed form agrees with the Marshall-Palmer DSD integral (<5%)',
      dsdAgrees, 'worst ' + (worst*100).toFixed(1) + '%');
check('the constant is the derived 10.7, not a hand-fitted value',
      Math.abs(RAIN_VIS_K - 10.7) < 0.05, String(RAIN_VIS_K));
/* Absolute anchors from the WMO No. 8 / Met Office visibility-in-rain
   tables — these are what the loose bound should always have been. */
check('light rain (1 mm/h) leaves ~10 km, not fog',
      rainVisibility(1) > 8 && rainVisibility(1) < 13,
      rainVisibility(1).toFixed(2) + ' km');
check('moderate rain (10 mm/h) leaves ~2.5 km',
      rainVisibility(10) > 1.8 && rainVisibility(10) < 3.5,
      rainVisibility(10).toFixed(2) + ' km');
check('a 50 mm/h downpour still leaves ~1 km (rain is not fog)',
      rainVisibility(50) > 0.6 && rainVisibility(50) < 1.4,
      rainVisibility(50).toFixed(2) + ' km');
check('a calm clear day sees tens of kilometres',
      deriveWeather({ u10: 3, rain: 0 }).visibilityKm > 20,
      deriveWeather({ u10: 3, rain: 0 }).visibilityKm.toFixed(1) + ' km');
/* Force 6 is a clear day: nothing is lofted yet, so a "wind haze" term must
   not already be eating the horizon. The old 60/(1+0.06U^2) curve reported
   7.3 km here, which is haze-grade visibility on a bright breezy afternoon. */
check('a fresh breeze (force 6) is still a clear day, not hazy',
      deriveWeather({ u10: 12, rain: 0 }).visibilityKm > 20,
      deriveWeather({ u10: 12, rain: 0 }).visibilityKm.toFixed(1) + ' km');
check('visibility only collapses once spindrift begins (force 7+)',
      deriveWeather({ u10: 20, rain: 0 }).visibilityKm <
      deriveWeather({ u10: 12, rain: 0 }).visibilityKm*0.5,
      `${deriveWeather({u10:12}).visibilityKm.toFixed(1)} → ${deriveWeather({u10:20}).visibilityKm.toFixed(1)} km`);
check('a hurricane is heavily obscured by spray',
      deriveWeather({ u10: 33, rain: 0 }).visibilityKm < 3,
      deriveWeather({ u10: 33, rain: 0 }).visibilityKm.toFixed(1) + ' km');
check('a storm with rain is heavily obscured',
      deriveWeather({ u10: 25, rain: 30 }).visibilityKm < 3,
      deriveWeather({ u10: 25, rain: 30 }).visibilityKm.toFixed(2) + ' km');
/* In a storm the wind-lofted spray haze, not the rain, is the limiting
   obscurant — the model must pick whichever is more restrictive. */
check('storm visibility is set by the spray haze, not the rain alone',
      deriveWeather({ u10: 25, rain: 30 }).visibilityKm <
      rainVisibility(30) + 1e-9,
      `${deriveWeather({u10:25,rain:30}).visibilityKm.toFixed(2)} km vs rain-only ${rainVisibility(30).toFixed(2)} km`);

console.log('── 8. spray onset matches the Beaufort description');
/* Beaufort force 7 (13.9 m/s): "spindrift begins to be seen".
   Force 11 (28.5 m/s): "the sea is completely white". */
check('no spindrift below force 7', deriveWeather({ u10: 12 }).spray === 0);
check('spindrift has begun by force 8', deriveWeather({ u10: 19 }).spray > 0.2,
      deriveWeather({ u10: 19 }).spray.toFixed(2));
check('the sea is fully white by force 11', deriveWeather({ u10: 29 }).spray >= 1.0,
      deriveWeather({ u10: 29 }).spray.toFixed(2));

console.log('── 9. the coupled state is self-consistent');
/* This is the property the old independent sliders could violate. */
const calm = deriveWeather({ u10: 3, fetchKm: 200 });
const storm = deriveWeather({ u10: 26, fetchKm: 800, rain: 30, cloud: 0.95 });
check('a storm raises bigger waves than a calm', storm.significantHeight > calm.significantHeight*10,
      `${calm.significantHeight.toFixed(2)} m → ${storm.significantHeight.toFixed(2)} m`);
check('a storm has vastly more whitecaps', storm.whitecapFraction > calm.whitecapFraction*100);
check('a storm has worse visibility', storm.visibilityKm < calm.visibilityKm);
check('a storm has longer-period waves', storm.peakPeriod > calm.peakPeriod);
check('calm water has no spray and no rain momentum',
      calm.spray === 0 && calm.rainMomentum === 0);
check('every derived quantity is finite',
      Object.values(storm).every(v => typeof v !== 'number' || Number.isFinite(v)));

console.log('── 10. cross-module agreement with app/precip.js');
/* Two modules independently model Marshall-Palmer rain: ocean/weather.js
   (closed form) and app/precip.js (full DSD moment integration, adopted
   from arena/01a068aa). They must not drift apart — a divergence means one
   of them has been edited without the other, which is exactly how the 10x
   visibility error survived in the first place. */
{
  const precip = await import('../src/app/precip.js');
  let agree = true, worstErr = 0;
  for (const R of [1, 2, 5, 10, 25, 50, 100]){
    const vWeather = rainVisibility(R);
    const vPrecip = 3.912/precip.rainExtinction(R)/1000;
    const err = Math.abs(vWeather - vPrecip)/vPrecip;
    worstErr = Math.max(worstErr, err);
    if (err > 0.05) agree = false;
  }
  check('weather.js and precip.js agree on rain visibility (<5%)',
        agree, 'worst ' + (worstErr*100).toFixed(1) + '%');
  /* Both must also agree that drops get bigger and faster with rate. */
  check('both modules agree drops grow with rain rate',
        (medianDropDiameter(50) > medianDropDiameter(1)) &&
        (precip.mpLambda(50) < precip.mpLambda(1)));
}

console.log(`\n${pass + fail} checks, ${fail ? fail + ' FAILURE(S)' : 'all pass'}`);
process.exitCode = fail ? 1 : 0;
