#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   SEA FOG PHYSICS VALIDATION
   ══════════════════════════════════════════════════════════════════════
   Asserts that src/ocean/seafog.js reproduces published thermodynamics and
   observed marine-fog climatology, not a curve that merely looks foggy.

   References:
     Sonntag (1990) Magnus coefficients — dew point from T and RH.
     Koschmieder (1924) — visibility V = 3.912/σ at 2% contrast.
     Wang (1985); Marine fog: A review, Ocean Modelling (2014) — advection
       fog needs SST ≤ 25 °C, air–sea difference 0.5–3 °C, wind 1.6–10.8 m/s.
     Springer, J. Ocean Univ. China 15 (2016) — N. Atlantic 1909–2008: fog
       most favourable at SST 5–15 °C, wind ≈ 8 m/s, essentially none above
       SST 25 °C.
     SKYbrary / NavCanada operational guidance — steam fog needs cold air
       (≈0 °C or below) over much warmer water.

   The central claim under test: fog is a CONSEQUENCE of the air being
   cooled below its dew point, not a density slider. A gale cannot be
   foggy, and warm tropical water cannot be foggy however humid the air.

   Usage: node tools/seafog-check.mjs
   ══════════════════════════════════════════════════════════════════════ */
import {
  dewPoint, relativeHumidity, saturationVapourPressure,
  visibilityFromExtinction, extinctionFromVisibility, windFavourability,
  deriveFog, SST_FOG_MAX, WIND_FOG_MIN, WIND_FOG_MAX, WIND_FOG_PEAK, KOSCHMIEDER
} from '../src/ocean/seafog.js';

let pass = 0, fail = 0;
function check(name, ok, detail){
  if (ok){ pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? '  — ' + detail : ''}`); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

console.log('── 1. dew point matches the Magnus reference values');
/* Worked examples from the Sensirion application note (Sonntag 1990
   coefficients): RH=10% @ 25 °C → −8.77 °C;  RH=90% @ 50 °C → 47.90 °C. */
check('RH 10% at 25 °C → −8.77 °C', near(dewPoint(25, 10), -8.77, 0.05),
      dewPoint(25, 10).toFixed(2));
check('RH 90% at 50 °C → 47.90 °C', near(dewPoint(50, 90), 47.90, 0.05),
      dewPoint(50, 90).toFixed(2));
check('saturated air has dew point equal to temperature',
      near(dewPoint(18, 100), 18, 0.01), dewPoint(18, 100).toFixed(3));
check('dew point never exceeds air temperature',
      [0, 5, 15, 25, 35].every(t => [20, 50, 80, 99].every(r => dewPoint(t, r) <= t + 1e-6)));
check('drier air has a lower dew point', dewPoint(20, 40) < dewPoint(20, 80));
/* Round-trip: RH → Td → RH must return the original. */
check('dew point and relative humidity are exact inverses',
      near(relativeHumidity(22, dewPoint(22, 63)), 63, 0.01),
      relativeHumidity(22, dewPoint(22, 63)).toFixed(3));
/* Saturation vapour pressure at 100 °C is one standard atmosphere. */
check('saturation vapour pressure at 20 °C ≈ 23.4 hPa',
      near(saturationVapourPressure(20), 23.4, 0.3),
      saturationVapourPressure(20).toFixed(2));

console.log('── 2. Koschmieder visibility law');
check('σ ↔ visibility are exact inverses',
      near(extinctionFromVisibility(visibilityFromExtinction(0.01)), 0.01, 1e-9));
check('the constant is ln(1/0.02) = 3.912', near(KOSCHMIEDER, 3.912, 1e-3));
/* The WMO fog threshold is 1 km visibility. */
check('1 km visibility corresponds to σ ≈ 0.0039 /m',
      near(extinctionFromVisibility(1000), 0.0039, 1e-4),
      extinctionFromVisibility(1000).toFixed(5));

console.log('── 3. the wind window: a gale is NOT foggy');
check('dead calm does not advect fog', windFavourability(0.5) === 0);
check('below the observed minimum there is no fog', windFavourability(WIND_FOG_MIN - 0.1) === 0);
check('the peak sits at the observed 8 m/s',
      windFavourability(WIND_FOG_PEAK) > 0.99, windFavourability(8).toFixed(3));
check('above the observed maximum turbulence mixes it out',
      windFavourability(WIND_FOG_MAX + 0.1) === 0);
check('a 20 m/s gale is completely clear', windFavourability(20) === 0);
/* This is the property a density slider gets backwards. */
const foggyAir = { airTempC: 18, rhPercent: 96, sstC: 14 };
check('the SAME humid air is foggy at 6 m/s and clear at 20 m/s',
      deriveFog({ ...foggyAir, u10: 6 }).extinction > 0 &&
      deriveFog({ ...foggyAir, u10: 20 }).extinction === 0);

console.log('── 4. advection fog needs the sea below the dew point');
/* Classic Grand Banks setup: warm moist southerly air over a cold current. */
const banks = deriveFog({ airTempC: 18, rhPercent: 95, sstC: 12, u10: 7 });
check('warm humid air over cold water fogs', banks.extinction > 0,
      `σ=${banks.extinction.toFixed(4)}, V=${banks.visibilityM.toFixed(0)} m`);
check('it is diagnosed as advection fog', banks.type === 'advection', banks.type);
check('the sea is indeed below the dew point', banks.dewPoint > 12,
      `Td=${banks.dewPoint.toFixed(1)} °C vs SST 12 °C`);
/* Same air, warmer sea: the sea can no longer cool the air to saturation. */
const warmSea = deriveFog({ airTempC: 18, rhPercent: 95, sstC: 17.9, u10: 7 });
check('raising the sea above the dew point clears the fog',
      warmSea.extinction < banks.extinction*0.25,
      `${banks.extinction.toFixed(4)} → ${warmSea.extinction.toFixed(4)}`);
/* Dry air cannot fog no matter how cold the sea. */
check('dry air over cold water stays clear',
      deriveFog({ airTempC: 18, rhPercent: 35, sstC: 5, u10: 7 }).extinction === 0);
check('deeper supersaturation gives denser fog',
      deriveFog({ airTempC: 20, rhPercent: 99, sstC: 10, u10: 7 }).extinction >
      deriveFog({ airTempC: 20, rhPercent: 99, sstC: 17, u10: 7 }).extinction);

console.log('── 5. tropical water does not make sea fog');
/* Observation: essentially no sea fog reported above SST 25 °C, because the
   air cannot be cooled far enough to saturate. */
check('SST 28 °C produces no fog even at 99% RH',
      deriveFog({ airTempC: 29, rhPercent: 99, sstC: 28, u10: 7 }).extinction === 0,
      `SST_FOG_MAX = ${SST_FOG_MAX} °C`);
check('the same humidity over a 12 °C sea does fog',
      deriveFog({ airTempC: 14, rhPercent: 99, sstC: 12, u10: 7 }).extinction > 0);
check('fog favours the observed SST 5-15 °C band',
      deriveFog({ airTempC: 12, rhPercent: 97, sstC: 9,  u10: 7 }).extinction >
      deriveFog({ airTempC: 25, rhPercent: 97, sstC: 22, u10: 7 }).extinction);

console.log('── 6. steam fog: cold air over warm water');
const steam = deriveFog({ airTempC: -8, rhPercent: 70, sstC: 4, u10: 3 });
check('arctic sea smoke forms', steam.extinction > 0,
      `σ=${steam.extinction.toFixed(4)}, type=${steam.type}`);
check('it is diagnosed as steam fog', steam.type === 'steam', steam.type);
check('a small air-sea difference does not make sea smoke',
      deriveFog({ airTempC: 2, rhPercent: 70, sstC: 4, u10: 3 }).type !== 'steam');
check('warm air over warm water makes no sea smoke',
      deriveFog({ airTempC: 20, rhPercent: 70, sstC: 24, u10: 3 }).type !== 'steam');

console.log('── 7. visibility is oceanographically sane');
const dense = deriveFog({ airTempC: 16, rhPercent: 99, sstC: 12, u10: 7 });
check('a 3-4 K crossing gives dense fog (under 300 m)',
      dense.visibilityM < 300, `${dense.visibilityM.toFixed(0)} m`);
check('clear conditions report effectively unlimited visibility',
      deriveFog({ airTempC: 20, rhPercent: 40, sstC: 19, u10: 5 }).visibilityM > 1e5);
check('density saturates at 1.0 and never exceeds it',
      deriveFog({ airTempC: 25, rhPercent: 100, sstC: 2, u10: 8 }).density <= 1.0);
check('reported visibility and extinction stay consistent',
      near(dense.visibilityM, KOSCHMIEDER/dense.extinction, 1),
      `${dense.visibilityM.toFixed(1)} vs ${(KOSCHMIEDER/dense.extinction).toFixed(1)}`);

console.log('── 8. every output is finite across the whole envelope');
let finite = true, ordered = true;
for (let t = -20; t <= 40; t += 2)
  for (let rh = 5; rh <= 100; rh += 5)
    for (let sst = -2; sst <= 32; sst += 4)
      for (const u of [0, 3, 8, 15, 25]){
        const f = deriveFog({ airTempC: t, rhPercent: rh, sstC: sst, u10: u });
        for (const v of Object.values(f))
          if (typeof v === 'number' && !Number.isFinite(v)) finite = false;
        if (f.density < 0 || f.density > 1) ordered = false;
        if (f.extinction < 0) ordered = false;
      }
check('no NaN or Infinity anywhere in the parameter envelope', finite);
check('density stays in 0..1 and extinction stays non-negative', ordered);

console.log(`\n${pass + fail} checks, ${fail ? fail + ' FAILURE(S)' : 'all pass'}`);
process.exitCode = fail ? 1 : 0;
