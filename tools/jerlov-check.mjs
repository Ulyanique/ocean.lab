#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════
   JERLOV WATER-OPTICS VALIDATION
   ══════════════════════════════════════════════════════════════════════
   Asserts that src/ocean/jerlov.js reproduces published inherent optical
   properties, not a plausible-looking curve.

   Reference data:
     Solonenko & Mobley, "Inherent optical properties of Jerlov water
     types", Applied Optics 54(17):5392 (2015), Tables 4 and 6.
     Pure-seawater cross-check: Applied Optics 54(3):546 (2015).

   The physical claim being defended: turbidity is CDOM + chlorophyll,
   which absorb almost only at short wavelengths.  Any model that scales
   the three channels uniformly (as this project did before) cannot
   reproduce the measured behaviour and will render murky water as merely
   dim blue instead of green-brown.

   Usage: node tools/jerlov-check.mjs
   ══════════════════════════════════════════════════════════════════════ */
import { JERLOV_TYPES, jerlovAt } from '../src/ocean/jerlov.js';

let pass = 0, fail = 0;
function check(name, ok, detail){
  if (ok){ pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? '  — ' + detail : ''}`); }
}
const close = (a, b, tol) => Math.abs(a - b) <= tol;

console.log('── 1. tabulated types match the published measurements');
/* Spot-check the endpoints against Solonenko & Mobley Tables 4 and 6,
   sampled at the sRGB primaries (R 640 nm, G 550 nm, B 450 nm). */
const I  = JERLOV_TYPES.find(t => t.id === 'I');
const C1 = JERLOV_TYPES.find(t => t.id === '1C');
check('Jerlov I  blue absorption ≈ 0.018 m⁻¹',  close(I.a[2], 0.0180, 1e-4), `${I.a[2]}`);
check('Jerlov I  green absorption ≈ 0.062 m⁻¹', close(I.a[1], 0.0620, 1e-4), `${I.a[1]}`);
check('Jerlov I  red absorption ≈ 0.318 m⁻¹',   close(I.a[0], 0.318, 2e-3),  `${I.a[0]}`);
check('Jerlov 1C blue absorption ≈ 0.105 m⁻¹',  close(C1.a[2], 0.1050, 1e-4), `${C1.a[2]}`);

console.log('── 2. red is water itself, blue is CDOM: the spectral signature');
/* This is the whole point. Water molecules dominate red absorption and
   barely change between types; CDOM dominates blue and changes hugely. */
const mR = C1.a[0]/I.a[0], mG = C1.a[1]/I.a[1], mB = C1.a[2]/I.a[2];
check('red barely changes clear→coastal (≈1.03×)',  close(mR, 1.03, 0.03), `${mR.toFixed(2)}×`);
check('green changes modestly (≈1.23×)',            close(mG, 1.23, 0.05), `${mG.toFixed(2)}×`);
check('blue changes drastically (≈5.83×)',          close(mB, 5.83, 0.15), `${mB.toFixed(2)}×`);
check('blue responds far more than red (the CDOM signature)', mB > mR*4,
      `blue ${mB.toFixed(2)}× vs red ${mR.toFixed(2)}×`);

console.log('── 3. every type stays physically ordered');
/* Red is always the most absorbed — that is why deep water is blue and
   why a red object goes grey a few metres down. */
let redDominates = true, monotone = true;
for (const t of JERLOV_TYPES) if (!(t.a[0] > t.a[1] && t.a[1] > 0)) redDominates = false;
for (let i = 1; i < JERLOV_TYPES.length; i++)
  if (JERLOV_TYPES[i].a[2] <= JERLOV_TYPES[i-1].a[2]) monotone = false;
check('red is the most absorbed channel in every type', redDominates);
check('blue absorption rises monotonically with turbidity', monotone,
      JERLOV_TYPES.map(t => t.a[2].toFixed(4)).join(' < '));

console.log('── 4. the clarity knob maps onto real water types');
const clear = jerlovAt(2.0), mid = jerlovAt(1.0), murky = jerlovAt(0.4);
check('clarity 2.0 selects the clearest ocean', clear.type === 'I', clear.type);
check('clarity 0.4 selects coastal water', murky.type === '1C', murky.type);
check('the default clarity sits in open-ocean water',
      ['I', 'IA', 'II'].includes(mid.type), mid.type);
check('clearer water absorbs less blue than murky water',
      clear.absorb[2] < murky.absorb[2],
      `${clear.absorb[2].toFixed(4)} < ${murky.absorb[2].toFixed(4)}`);

console.log('── 5. the interpolation preserves the measured spectral tilt');
/* Interpolated water must never invert the channel ordering or overshoot
   the tabulated envelope — a smooth slider must still be real water. */
let envelopeOk = true, orderOk = true;
const aMin = [Math.min(...JERLOV_TYPES.map(t => t.a[0])),
              Math.min(...JERLOV_TYPES.map(t => t.a[1])),
              Math.min(...JERLOV_TYPES.map(t => t.a[2]))];
const aMax = [Math.max(...JERLOV_TYPES.map(t => t.a[0])),
              Math.max(...JERLOV_TYPES.map(t => t.a[1])),
              Math.max(...JERLOV_TYPES.map(t => t.a[2]))];
for (let c = 0.15; c <= 3.0; c += 0.01){
  const j = jerlovAt(c);
  for (let ch = 0; ch < 3; ch++)
    if (j.absorb[ch] < aMin[ch] - 1e-9 || j.absorb[ch] > aMax[ch] + 1e-9) envelopeOk = false;
  if (!(j.absorb[0] > j.absorb[1] && j.absorb[1] > j.absorb[2] * 0.15)) orderOk = false;
}
check('interpolated absorption never leaves the measured envelope', envelopeOk);
check('red stays dominant across the whole slider range', orderOk);

console.log('── 6. blue attenuation length is oceanographically sane');
/* 1/e depth for blue light: tens of metres in clear ocean, a few metres
   in coastal water. Jerlov`s own "1% light depth" tables put clear ocean
   near 80 m euphotic depth, coastal water under 25 m. */
const zClear = 1/clear.absorb[2], zMurky = 1/murky.absorb[2];
check('clear ocean blue 1/e depth is 30-70 m', zClear > 30 && zClear < 70,
      `${zClear.toFixed(1)} m`);
check('coastal blue 1/e depth is under 15 m', zMurky < 15, `${zMurky.toFixed(1)} m`);
check('red 1/e depth is only a few metres (why red vanishes first)',
      1/clear.absorb[0] < 5, `${(1/clear.absorb[0]).toFixed(2)} m`);

console.log(`\n${pass + fail} checks, ${fail ? fail + ' FAILURE(S)' : 'all pass'}`);
process.exitCode = fail ? 1 : 0;
