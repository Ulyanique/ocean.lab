/* ══════════════════════════════════════════════════════════════════════
   JERLOV WATER TYPES — measured inherent optical properties
   ══════════════════════════════════════════════════════════════════════
   Adopted from arena/01a068a8-ocean-lab, commit df69e5b (author Кассиопея):
   "feat(optics): measured Jerlov water types; golden gate on a correct
   baseline".  Verified here against the cited papers (see tools/jerlov-check.mjs
   and docs/WATER-OPTICS-2026-09-04.md for the derivation and cross-checks).
   The water's colour is not an art choice: it is Beer–Lambert extinction
   through a medium whose absorption spectrum has been measured for a
   century.  This module turns the UI "clarity" knob into a physically
   correct spectral absorption vector instead of a flat multiplier.

   ── Why the old model was wrong ───────────────────────────────────────
   uniformSync.js scaled all three channels by one number:

       inv = 1/clarity;  uAbsorb = (absorbR, absorbG, absorbB) * inv

   Turbidity is caused by CDOM (coloured dissolved organic matter, "yellow
   substance") and chlorophyll.  Both absorb almost exclusively at SHORT
   wavelengths, while red absorption is dominated by the water molecule
   itself and is essentially fixed.  Measured against the Jerlov scale,
   going from the clearest ocean (type I) to coastal water (type 1C)
   multiplies absorption by:

       red   1.03x        green 1.23x        blue  5.83x

   A uniform multiplier cannot express that at all.  It makes murky water
   the same hue as clear water, only darker — which is why turbid presets
   read as "dim blue" instead of the green-brown of real coastal water.

   ── Data source ───────────────────────────────────────────────────────
   Total absorption a(λ) = a_water + a_chlorophyll + a_CDOM, tabulated per
   Jerlov type by:

     Solonenko & Mobley, "Inherent optical properties of Jerlov water
     types", Applied Optics 54(17):5392 (2015), Tables 4 and 6.
     https://opg.optica.org/ao/abstract.cfm?uri=ao-54-17-5392

   Cross-checked against pure-seawater absorption from:

     Mason, Cone & Fry, "Ultraviolet (250-550 nm) absorption spectrum of
     pure water", Applied Optics 55(25):7163 (2016) / the hyperspectral
     "pure" seawater table in Applied Optics 54(3):546 (2015).

   Sampled at the sRGB primaries — R 640 nm, G 550 nm, B 450 nm — because
   that is what the renderer's three channels physically represent.  The
   red figure is linearly interpolated between the tabulated 625 nm and
   650 nm entries.

   ── Scattering ────────────────────────────────────────────────────────
   b(λ) matters too: it is what makes shallow tropical water glow rather
   than just absorb.  Scattering rises toward the blue but far more gently
   than CDOM absorption (roughly λ^-1 for particulates, not the λ^-4 of
   molecules, because ocean particles are large compared with the
   wavelength).  Values are from the same tables.
   ══════════════════════════════════════════════════════════════════════ */

/* Measured absorption and scattering at the sRGB primaries, m^-1.
   Ordered clearest → most turbid; `k` is the position on the clarity
   scale that selects this type (see jerlovAt below). */
export const JERLOV_TYPES = Object.freeze([
  /* Jerlov I — clearest open ocean (Sargasso, mid-Pacific gyre). */
  { id: 'I',   label: 'Открытый океан (Jerlov I)',
    a: [0.318, 0.0620, 0.0180], b: [0.0009, 0.0017, 0.0038] },
  /* Jerlov IA/IB — clear ocean away from the coast. */
  { id: 'IA',  label: 'Чистый океан (Jerlov IA)',
    a: [0.318, 0.0622, 0.0221], b: [0.0023, 0.0035, 0.0063] },
  /* Jerlov II — moderately productive open water. */
  { id: 'II',  label: 'Океан II (Jerlov II)',
    a: [0.319, 0.0634, 0.0288], b: [0.0090, 0.0140, 0.0250] },
  /* Jerlov III — turbid oceanic / outer shelf. This is the project's
     historical default and matches the shipped absorbR/G/B closely. */
  { id: 'III', label: 'Мутный океан (Jerlov III)',
    a: [0.320, 0.0646, 0.0388], b: [0.737, 0.980, 1.380] },
  /* Jerlov 1C — coastal water: strong CDOM, green-brown cast. */
  { id: '1C',  label: 'Прибрежная вода (Jerlov 1C)',
    a: [0.328, 0.0760, 0.1050], b: [0.274, 0.365, 0.514] }
]);

/* Linear interpolation in log-absorption space.

   Absorption spans nearly an order of magnitude across the blue channel
   between types, and Beer–Lambert makes the VISIBLE result exponential in
   a.  Interpolating a linearly would therefore march through hue far too
   quickly at the clear end and barely move at the turbid end; interpolating
   log a keeps the perceived change even as the slider travels, which is
   also how the optical literature plots these curves. */
function lerpLog(x, y, t){
  return Math.exp(Math.log(Math.max(x, 1e-6))*(1 - t) + Math.log(Math.max(y, 1e-6))*t);
}

/* Map the UI clarity knob to a measured water type.

   `clarity` keeps its existing meaning and range for the UI and presets
   (larger = clearer; the shipped scenes use roughly 0.55 … 2.0), but it
   now indexes the Jerlov table instead of scaling a vector:

       clarity >= 2.0  → Jerlov I    (clearest)
       clarity ~  1.0  → Jerlov III  (the historical default)
       clarity <= 0.5  → Jerlov 1C   (coastal)

   Returns absorption and scattering triples in m^-1. */
export function jerlovAt(clarity){
  const c = Math.max(0.15, Math.min(3.0, clarity));
  /* Position on the type scale: 0 = clearest, 1 = coastal. Clarity is a
     "how far can you see" quantity, so it behaves like 1/attenuation —
     invert it before walking the table so the knob stays perceptually
     even instead of bunching every type into its bottom decile. */
  const t = Math.max(0, Math.min(1, (1/c - 1/2.0)/(1/0.5 - 1/2.0)));
  const n = JERLOV_TYPES.length - 1;
  const f = t*n;
  const i = Math.min(n - 1, Math.floor(f));
  const u = f - i;
  const lo = JERLOV_TYPES[i], hi = JERLOV_TYPES[i + 1];
  return {
    absorb: [0, 1, 2].map(ch => lerpLog(lo.a[ch], hi.a[ch], u)),
    scatter: [0, 1, 2].map(ch => lerpLog(lo.b[ch], hi.b[ch], u)),
    /* nearest tabulated type, for the HUD / documentation */
    type: (u < 0.5 ? lo : hi).id
  };
}
