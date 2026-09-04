/* ══════════════════════════════════════════════════════════════════════
   WEATHER — one coupled meteorological state, not a bag of sliders
   ══════════════════════════════════════════════════════════════════════
   Everything the renderer needs to know about the weather derives from a
   very small set of *causes*:

       U10      wind speed 10 m above the sea      (m/s)
       fetch    distance the wind has blown over water (km)
       R        rain rate                          (mm/h)
       cloud    cloud cover fraction               (0..1)

   Every other quantity — wave height, whitecap coverage, spray, air
   visibility, ripple energy, foam decay — is a *consequence* and is
   computed here from published relations. Nothing in this file is a
   tuning knob dressed up as physics; every constant carries its source.

   ── Why this module exists ────────────────────────────────────────────
   The parameters already existed in config.js (windSpeed, fetch, swellHs,
   foamAmount, rain, fog, …) but were mutually independent: a preset could
   ask for a 24 m/s storm with 0.6 m waves and no whitecaps, which is not a
   sea state that exists on Earth. Coupling them means the sea state can
   only ever be one a meteorologist would recognise.

   ── The relations, and where they come from ───────────────────────────

   1. FETCH-LIMITED WAVE GROWTH (Hasselmann et al. 1973, JONSWAP; as
      tabulated in the USACE Coastal Engineering Manual II-1). In
      dimensionless form, with X* = gX/U² and e* = g²E/U⁴:

          e* = 1.6e-7 · X*      capped at   e*_PM = 3.64e-3
          Hs = 4√E

      The cap is the Pierson–Moskowitz fully-developed limit: past it, more
      fetch adds no energy because the waves travel with the wind. This
      single formula is why a gale in a bay is survivable and the same gale
      in mid-Atlantic is not, and it reproduces the published Beaufort
      "probable wave height" column at realistic ocean fetches.

   2. PEAK PERIOD (same source):
          f_p* = 3.5 · X*^(−0.33),  f_p = f_p* · g/U
      capped at the PM peak f_p = 0.13·g/U (Pierson 1977).

   3. WHITECAP COVERAGE — Monahan & Muir (1984): W = 3.84e-6 · U10^3.41.
      Already used by ocean/foam.js for the λT calibration; re-exported
      here so the wind and the foam cannot disagree.

   4. RAIN → VISIBILITY. Marshall–Palmer drop-size distribution (1948)
      integrated for extinction (Koschmieder, Q_ext = 2) gives
          V ≈ 10.7 / R^0.63   (km, R in mm/h)   [was 1.1: 10× error, fixed]
      Rain is a far weaker visibility obscurant than fog per unit of
      "weather", which is why heavy rain still leaves a visible horizon.

   5. RAIN → SURFACE RIPPLES. The momentum flux delivered by rain scales
      as R·v_terminal, and Gunn & Kinzer (1949) — via the Atlas et al.
      (1973) fit v = 9.65 − 10.3·e^(−0.6D) — give the fall speed, with the
      Marshall–Palmer median diameter D0 ≈ 0.9·R^0.21 mm.  So heavier rain
      does not merely mean *more* drops: it means *bigger, faster* drops,
      and the ripple field grows faster than linearly in R.

   6. SPRAY / SPINDRIFT threshold. The Beaufort scale puts the onset of
      blown spindrift at force 7 (≈13.9 m/s) and "sea completely white" at
      force 11 (≈28.5 m/s); we ramp between those two measured points
      rather than inventing a curve.
   ══════════════════════════════════════════════════════════════════════ */

export const G = 9.81;

/* ── Beaufort scale, WMO definition ────────────────────────────────────
   Wind limits are the internationally adopted values (10 m reference
   height). `hs` is the published "probable wave height" for open sea and
   is used ONLY to validate our derived Hs in tools/weather-check.mjs — the
   renderer computes Hs from the growth law, never from this table. */
export const BEAUFORT = Object.freeze([
  { n: 0,  max: 0.5,  name: 'Штиль',            hs: 0.0 },
  { n: 1,  max: 1.5,  name: 'Тихий',            hs: 0.1 },
  { n: 2,  max: 3.3,  name: 'Лёгкий',           hs: 0.2 },
  { n: 3,  max: 5.4,  name: 'Слабый',           hs: 0.6 },
  { n: 4,  max: 7.9,  name: 'Умеренный',        hs: 1.0 },
  { n: 5,  max: 10.7, name: 'Свежий',           hs: 1.9 },
  { n: 6,  max: 13.8, name: 'Сильный',          hs: 2.9 },
  { n: 7,  max: 17.1, name: 'Крепкий',          hs: 4.1 },
  { n: 8,  max: 20.7, name: 'Очень крепкий',    hs: 5.5 },
  { n: 9,  max: 24.4, name: 'Шторм',            hs: 7.0 },
  { n: 10, max: 28.4, name: 'Сильный шторм',    hs: 8.8 },
  { n: 11, max: 32.6, name: 'Жестокий шторм',   hs: 11.0 },
  { n: 12, max: Infinity, name: 'Ураган',       hs: 14.0 }
]);

export function beaufort(u10){
  const u = Math.max(0, u10);
  for (const b of BEAUFORT) if (u <= b.max) return b;
  return BEAUFORT[BEAUFORT.length - 1];
}

/* Pierson–Moskowitz fully-developed limits, in the dimensionless form used
   by the JONSWAP growth law (CEM II-1). */
export const PM_ENERGY = 3.64e-3;   // e* ceiling
export const PM_PEAK   = 0.133;     // f_p* ceiling (Pierson 1977)

/* ── Fetch-limited significant wave height ─────────────────────────────
   Returns Hs in metres. `fetchKm` is the over-water distance the wind has
   blown; the open ocean is effectively unlimited (the PM cap takes over
   around 1000 km at storm winds). */
export function significantHeight(u10, fetchKm){
  const U = Math.max(0.1, u10);
  const X = Math.max(0, fetchKm)*1000;
  const Xs = G*X/(U*U);
  const es = Math.min(1.6e-7*Xs, PM_ENERGY);
  const E = es*Math.pow(U, 4)/(G*G);
  return 4*Math.sqrt(E);
}

/* ── Peak period of the wind sea ───────────────────────────────────────
   Longer fetch → longer, faster waves, until the PM limit. Seconds. */
export function peakPeriod(u10, fetchKm){
  const U = Math.max(0.1, u10);
  const X = Math.max(1, fetchKm)*1000;
  const Xs = G*X/(U*U);
  /* f_p* = 3.5·X*^-0.33, floored at the fully-developed value */
  const fps = Math.max(PM_PEAK, 3.5*Math.pow(Math.max(Xs, 1e-6), -0.33));
  const fp = fps*G/U;
  return 1/Math.max(fp, 1e-4);
}

/* ── Monahan & Muir (1984) whitecap fraction ───────────────────────────
   W = 3.84e-6·U10^3.41. Mirrors ocean/foam.js so wind and foam agree.

   VALIDITY: the power law is fitted to observations in roughly 4-20 m/s.
   Extrapolated past that it diverges — it predicts 22% coverage at 25 m/s
   and 42% at 30 m/s, whereas field observations of whitecap *coverage*
   (as distinct from the streaked spindrift that dominates the visual
   impression of a storm) saturate around 10-15%. Blindly extrapolating
   would drive the foam sim to a uniform white sheet at hurricane winds.

   So the law is applied unmodified through its fitted range and then
   rolled over smoothly onto a 15% asymptote. The two pieces meet at
   MONAHAN_VALID_MAX with matching value, so the reference calibration at
   11 m/s (used by ocean/foam.js for λT) is untouched.

   `whitecapFractionRaw` exposes the unclamped law for the calibration
   path, which must keep using the literal published relation. */
export const MONAHAN_K = 3.84e-6, MONAHAN_P = 3.41;
export const MONAHAN_VALID_MAX = 20.0;   // m/s, upper edge of the fit
export const WHITECAP_CEILING = 0.15;    // observed saturation coverage

export function whitecapFractionRaw(u10){
  return MONAHAN_K*Math.pow(Math.max(0, u10), MONAHAN_P);
}
export function whitecapFraction(u10){
  const u = Math.max(0, u10);
  if (u <= MONAHAN_VALID_MAX) return whitecapFractionRaw(u);
  /* Exponential approach to the ceiling, matched in value at the seam.
     The rate is set so the curve is still visibly climbing through the
     storm range rather than flattening the moment the fit ends. */
  const w0 = whitecapFractionRaw(MONAHAN_VALID_MAX);
  const gap = Math.max(WHITECAP_CEILING - w0, 1e-6);
  return WHITECAP_CEILING - gap*Math.exp(-(u - MONAHAN_VALID_MAX)/9.0);
}

/* ── Rain: Marshall–Palmer drop statistics ─────────────────────────────
   Median volume diameter, mm. MP slope Λ = 4.1·R^-0.21 mm^-1 and
   D0 ≈ 3.67/Λ for an exponential distribution. */
export function medianDropDiameter(rateMmH){
  const R = Math.max(1e-3, rateMmH);
  return 3.67/(4.1*Math.pow(R, -0.21));
}
/* Terminal fall speed of that drop, m/s — Atlas et al. (1973) fit to the
   Gunn & Kinzer (1949) measurements. */
export function dropFallSpeed(diameterMm){
  const D = Math.max(0, diameterMm);
  return Math.max(0, 9.65 - 10.3*Math.exp(-0.6*D));
}
/* ── Rain visibility, km ───────────────────────────────────────────────
   Derived, not fitted by eye. Koschmieder V = 3.912/β, with the extinction
   coefficient obtained by integrating the Marshall–Palmer distribution
   N(D) = N₀·exp(−ΛD) over the geometric cross-section:

       β = ∫ (π/4)·Q_ext·D²·N(D) dD
         = (π/2)·N₀·∫ D²·e^(−ΛD) dD          (Q_ext → 2 for D ≫ λ_light)
         = π·N₀/Λ³

   With N₀ = 8000 mm⁻¹m⁻³ and Λ = 4.1·R^(−0.21) mm⁻¹ this evaluates to

       V ≈ 10.7 · R^(−0.63)   km

   giving 10.7 km at 1 mm/h, 2.5 km at 10 mm/h and 0.9 km at 50 mm/h, which
   is what the WMO No. 8 and Met Office visibility-in-rain tables report.

   CORRECTION (2026-09-04): this shipped as 1.1·R^(−0.63) — a factor-of-ten
   error that put LIGHT rain at 1.1 km and a moderate 10 mm/h shower at
   260 m, i.e. fog. Caught by arena/01a068aa (Гелиос) and confirmed in 01a068a8 by
   integrating the DSD independently (see tools/weather-check.mjs, which now
   cross-checks the closed form against a numerical integration instead of
   the useless "> 50 m" bound that let the error through). */
export const RAIN_VIS_K = 10.7, RAIN_VIS_P = 0.63;
export function rainVisibility(rateMmH){
  const R = Math.max(1e-4, rateMmH);
  return RAIN_VIS_K/Math.pow(R, RAIN_VIS_P);
}

/* Numerical twin of the above: integrate the Marshall–Palmer DSD directly.
   Kept so the closed form can never drift from the distribution it claims
   to come from — the test asserts the two agree. */
export function rainVisibilityFromDSD(rateMmH, N0 = 8000){
  const R = Math.max(1e-4, rateMmH);
  const lam = 4.1*Math.pow(R, -0.21);          // mm^-1
  /* ∫₀^∞ D²e^(−ΛD) dD = 2/Λ³, so β = (π/2)·N₀·2/Λ³ in mm²/m³ */
  const betaMm2 = (Math.PI/2)*N0*(2/Math.pow(lam, 3));
  const beta = betaMm2*1e-6;                   // mm²/m³ → m²/m³ = 1/m
  return (KOSCHMIEDER_C/beta)/1000;            // m → km
}
export const KOSCHMIEDER_C = 3.912;            // ln(1/0.02), 2% contrast

/* ── The coupled state ─────────────────────────────────────────────────
   Given the four causes, derive everything the renderer needs. All outputs
   carry their unit; the caller maps them onto uniforms. */
export function deriveWeather({ u10 = 11, fetchKm = 210, rain = 0, cloud = 0.28 } = {}){
  const U = Math.max(0, u10);
  const bft = beaufort(U);
  const hs = significantHeight(U, fetchKm);
  const tp = peakPeriod(U, fetchKm);
  const whitecap = whitecapFraction(U);

  /* Spray/spindrift: Beaufort puts onset at force 7 (13.9 m/s) and a fully
     white sea at force 11 (28.5 m/s). Linear ramp between the two measured
     anchors, clamped. */
  const spray = Math.max(0, Math.min(1, (U - 13.9)/(28.5 - 13.9)));

  /* Rain drop physics */
  const d0 = medianDropDiameter(rain);
  const vTerm = dropFallSpeed(d0);
  /* Momentum flux ∝ R·v: this is what actually stirs the surface, and it
     is why the ripple response is superlinear in rain rate. Normalised to
     a 10 mm/h reference so 1.0 means "steady moderate rain". */
  const ref = 10*dropFallSpeed(medianDropDiameter(10));
  const rainMomentum = rain > 0 ? (rain*vTerm)/ref : 0;

  /* Visibility: rain and the wind-driven haze compete; take the more
     restrictive. Sea haze rises with wind because of lofted spray. */
  const visRain = rain > 0 ? rainVisibility(rain) : Infinity;
  /* Wind-driven obscuration is SPRAY, so it must be keyed to the spindrift
     onset, not to wind speed as such. The previous curve, 60/(1+0.06·U²),
     reported 7.3 km at a moderate 11 m/s breeze — but Beaufort force 6 is a
     clear day with excellent visibility; nothing is being lofted yet. Real
     marine air runs 20–50 km until spray starts tearing off the crests at
     force 7 (13.9 m/s), after which visibility collapses fast: force 9
     "spray may affect visibility", force 11 "visibility is affected"
     seriously. Anchoring to the same `spray` ramp used for the spindrift
     particles keeps the two from disagreeing. */
  const visHaze = 45/(1 + 21*spray);        // km: 45 clear → ~2 in full spindrift
  const visibilityKm = Math.min(visRain, visHaze);

  return {
    u10: U, fetchKm, rain, cloud,
    beaufort: bft.n, beaufortName: bft.name,
    /* sea state */
    significantHeight: hs,       // m
    peakPeriod: tp,              // s
    whitecapFraction: whitecap,  // 0..1
    spray,                       // 0..1
    /* precipitation */
    dropDiameter: d0,            // mm
    dropFallSpeed: vTerm,        // m/s
    rainMomentum,                // normalised, 1 = 10 mm/h
    /* atmosphere */
    visibilityKm,
    /* Is the sea fully developed at this fetch? Useful for the HUD: it is
       the difference between "the waves are still growing" and "this is as
       big as it gets for this wind". */
    fullyDeveloped: G*(fetchKm*1000)/(Math.max(0.1, U)**2) *1.6e-7 >= PM_ENERGY
  };
}
