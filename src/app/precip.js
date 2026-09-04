/* ══════════════════════════════════════════════════════════════════════
   PRECIPITATION MICROPHYSICS — one drop-size distribution, every effect
   ══════════════════════════════════════════════════════════════════════
   Pure functions, no renderer imports: node-testable (tools/precip-check.mjs).

   Everything the renderer needs to know about falling rain or snow —
   how many streaks, how long, how fast, how many impact rings the sea
   gets, how rough the mirror becomes, how far one can see, how much the
   sun dims under the shaft, how loud it is — follows from ONE object:
   the drop-size distribution N(D) at a given rain rate R (mm/h).

   ── The distribution ──────────────────────────────────────────────────
   Marshall & Palmer (1948, J. Meteor. 5:165), still the operational
   default in radar meteorology:

       N(D) = N0 · exp(−Λ D)       N0 = 8000 m⁻³ mm⁻¹
       Λ    = 4.1 · R^−0.21  mm⁻¹  (R in mm/h)

   Moments are Γ-functions:  M_n = ∫ Dⁿ N dD = N0 · Γ(n+1) / Λ^(n+1).

   ── Fall speed ────────────────────────────────────────────────────────
   Atlas & Ulbrich (1977, J. Appl. Meteor. 16:1322) power-law fit to the
   Gunn & Kinzer (1949) measurements, valid 0.5 ≤ D ≤ 5 mm:

       v(D) = 3.778 · D^0.67   m/s  (D in mm)

   The pair is nearly self-consistent: re-integrating (π/6)∫D³ v N dD
   returns 1.06–1.16 × R (Uijlenhoet 2001, HESS 5:615 discusses this bias
   and the consistent set Λ = 4.23·R^−0.214).  tools/precip-check.mjs
   guards the shape of that bias, not "exact equality".

   ── What we derive (and where it goes) ───────────────────────────────
   • dropFlux(R, Dmin)  drops ≥ Dmin crossing 1 m² per second
       → rain.js streak-pool density (Dmin 0.8 mm: below that a drop is
         invisible against the sky at any distance beyond arm's length)
       → ripples.js ring injection (Dmin 2 mm: the ripple field's 33 cm
         texel cannot resolve the crater of a smaller drop)
   • liquidWaterContent(R)   g/m³ — rainbow strength (sky.js)
   • meanFallSpeed(R)        mass-weighted v — streak length (rain.js)
   • rainExtinction(R)       β m⁻¹ — aerial perspective (uPrecipExt),
                             sun dimming under the cloud base, fog
   • snowExtinction(R, wet)  β for snow (Rasmussen et al. 1999)
   • visibility(β)           Koschmieder 3.912/β — HUD readout
   • ringWaveMSS(R)          added mean-square slope of the sea surface
                             (Bliven, Sobieski & Craeye 1997; Balasubramaniam
                             & Ruf 2020) — specular roughness (surface.js)
   • rainEddyViscosity(R)    Tsimplis (1992) "rain calms the sea" — damps
                             the sub-grid capillary ripples (uniformSync.js)
   • snowFraction(T)         Dai (2008) rain/snow phase — everything
   • rainClassOf(R)          WMO intensity class — HUD/UI

   All quantities are SI (or the meteorological mm, mm/h where stated).
   ══════════════════════════════════════════════════════════════════════ */

import { beaufort as beaufortRow } from '../ocean/weather.js';

export const MP_N0 = 8000;          // m⁻³ mm⁻¹   Marshall–Palmer intercept
export const MP_LAMBDA_A = 4.1;     // mm⁻¹       Λ = A · R^B
export const MP_LAMBDA_B = -0.21;
export const AU_V0 = 3.778;         // m s⁻¹ mm⁻ᵖ  Atlas–Ulbrich v = v0 · D^p
export const AU_P  = 0.67;
export const KOSCHMIEDER = 3.912;   // ln(1/0.02): 2 % contrast threshold
export const RHO_WATER = 1000;      // kg/m³
export const G = 9.81;

/* Lanczos approximation of Γ(x), |error| < 1e-10 for x > 0.5 (Numerical
   Recipes §6.1). Needed for the non-integer moments M_{3.67}, M_{0.67}. */
const LG = [676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012,
  9.9843695780195716e-6, 1.5056327351493116e-7];
export function gamma(x){
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
  x -= 1;
  let a = 0.99999999999980993;
  const t = x + 7.5;
  for (let i = 0; i < 8; i++) a += LG[i] / (x + i + 1);
  return Math.sqrt(2 * Math.PI) * Math.pow(t, x + 0.5) * Math.exp(-t) * a;
}

/* Λ(R), mm⁻¹.  R floored at 0.05 mm/h — below that there is no "rain",
   and Λ would diverge. */
export function mpLambda(rateMmH){
  return MP_LAMBDA_A * Math.pow(Math.max(rateMmH, 0.05), MP_LAMBDA_B);
}

/* n-th moment of the DSD, units mmⁿ m⁻³. */
export function dsdMoment(n, rateMmH){
  const L = mpLambda(rateMmH);
  return MP_N0 * gamma(n + 1) / Math.pow(L, n + 1);
}

/* Physical terminal-velocity ceiling.  Gunn & Kinzer (1949) measured the
   fall speed asymptote of the largest stable raindrops at ≈9.65 m/s; the
   Atlas et al. (1973) exponential fit v = 9.65 − 10.3·e^(−0.6D) approaches
   it from below and never exceeds it. */
export const V_TERMINAL_MAX = 9.65;

/* Terminal fall speed of a drop of diameter D mm, m/s.  Clamped to the
   6 mm break-up limit (Pruppacher & Klett ch. 10: drops above ~5–6 mm
   are hydrodynamically unstable and shatter).

   The Atlas–Ulbrich POWER law is only a fit over 0.5 ≤ D ≤ 5 mm and, being
   unbounded, runs away past it: it returns 11.1 m/s at D = 5 mm and
   12.5 m/s at the 6 mm clamp, both above the measured 9.65 m/s asymptote —
   i.e. faster than any raindrop can physically fall. Inside the fitted band
   it is the better fit (within ~8% of Gunn–Kinzer over 1–4 mm), so keep it
   there and cap it at the measured ceiling rather than swapping the fit. */
export function terminalVelocity(Dmm){
  const D = Math.min(Math.max(Dmm, 0), 6);
  return Math.min(AU_V0 * Math.pow(D, AU_P), V_TERMINAL_MAX);
}

/* Rain rate re-integrated from the DSD, mm/h — the closure check.
   R = (π/6)·∫ D³ v(D) N(D) dD  with D³ in mm³ → 1e-9 m³ and ×3.6e6 to mm/h. */
export function rainRateFromDSD(rateMmH){
  const M = AU_V0 * dsdMoment(3 + AU_P, rateMmH);        // mm^3.67 m⁻³ · m/s
  return 3.6e-3 * (Math.PI / 6) * M;
}

/* Number flux of drops with D ≥ Dmin through a horizontal m², per second:
   ∫_{Dmin}^{∞} v(D) N(D) dD.  Upper incomplete Γ via 600-step Simpson on
   [Dmin, Dmin + 25/Λ] — the integrand has decayed by e⁻²⁵ there. */
export function dropFlux(rateMmH, DminMm = 0){
  if (rateMmH <= 0.05) return 0;
  const L = mpLambda(rateMmH);
  const a = Math.max(DminMm, 0), b = a + 25 / L, n = 600, h = (b - a) / n;
  const f = D => terminalVelocity(D) * MP_N0 * Math.exp(-L * D);
  let s = f(a) + f(b);
  for (let i = 1; i < n; i++) s += f(a + i * h) * (i % 2 ? 4 : 2);
  return s * h / 3;
}

/* Liquid water content, g/m³: (π/6)·ρ·M₃ with mm³ → m³ and kg → g. */
export function liquidWaterContent(rateMmH){
  if (rateMmH <= 0.05) return 0;
  return (Math.PI / 6) * 1e-3 * dsdMoment(3, rateMmH);
}

/* Mass-weighted mean fall speed, m/s: M_{3+p}/M₃ · v0. */
export function meanFallSpeed(rateMmH){
  if (rateMmH <= 0.05) return 0;
  return AU_V0 * dsdMoment(3 + AU_P, rateMmH) / dsdMoment(3, rateMmH);
}

/* Extinction coefficient of rain, m⁻¹.  Drops are ≫ λ, so Q_ext = 2
   (van de Hulst's extinction paradox): β = (π/4)·2·M₂ with mm² → m².
   1 mm/h → 3.6e-4 (10.7 km), 10 → 1.6e-3 (2.5 km), 50 → 4.3e-3 (0.9 km):
   the operational V ≈ 1.1·R^−0.63 km curve to within 10 %. */
export function rainExtinction(rateMmH){
  if (rateMmH <= 0.05) return 0;
  return (Math.PI / 4) * 2 * dsdMoment(2, rateMmH) * 1e-6;
}

/* Extinction of falling snow at liquid-equivalent rate S mm/h.
   Rasmussen et al. (1999, J. Appl. Meteor. 38:1542): visibility ∝ S^−2/3,
   dry dendritic snow at 2 mm/h → ~0.3–0.6 km, wet/rimed snow ~4× more
   transparent per unit mass (denser, smaller cross-section).  Anchored
   at 630 m for dry 2 mm/h; `wet` 0..1 blends toward the 4× value. */
export function snowExtinction(rateMmH, wet = 0){
  if (rateMmH <= 0.05) return 0;
  const betaDry = (KOSCHMIEDER / 630) * Math.pow(rateMmH / 2, 0.67);
  return betaDry / (1 + 3 * Math.min(Math.max(wet, 0), 1));
}

/* Koschmieder meteorological visibility, m (Infinity for β = 0). */
export function visibility(beta){
  return beta > 0 ? KOSCHMIEDER / beta : Infinity;
}

/* ── Rain on the sea surface ───────────────────────────────────────────
   Each impact excites a ring-wave packet (λ 2–20 cm).  Bliven, Sobieski &
   Craeye (1997, IJRS 18:221) measured the ring-wave height spectrum: a
   log-Gaussian around 5–6 Hz whose variance grows ~linearly with rate
   (×9 for ×8 rate, 25 → 200 mm/h), rms height ≈ 0.5 mm at 25 mm/h.
   Balasubramaniam & Ruf (2020, RSE 239:111607) add it linearly to the
   Elfouhaily wind spectrum for GNSS-R; the slope variance mss = ∫k²S dk
   of the ring field is what the specular lobe sees.  With their spectral
   shape the ring mss at 50 mm/h is ≈ 0.012 — 40 % of the Cox–Munk clean
   surface mss at 5 m/s — so heavy rain visibly "frosts" a calm sea.
   (An earlier draft scaled this with the DSD moment M_{6+2p}: it grew as
   R^2.5 and reached 0.136 at 200 mm/h — unphysical; the measured growth
   is linear because impacts are independent and the packet size is set
   by the crater, not by the rate.) */
export const RING_MSS_ANCHOR_R = 50;
export const RING_MSS_ANCHOR   = 0.012;
export function ringWaveMSS(rateMmH){
  return rateMmH > 0.05 ? RING_MSS_ANCHOR * rateMmH / RING_MSS_ANCHOR_R : 0;
}
/* Cox & Munk (1954) clean-surface total mss = 0.003 + 5.12e-3·U10. */
export function coxMunkMSS(u10){
  return 0.003 + 5.12e-3 * Math.max(u10, 0);
}

/* Tsimplis (1992, JPO 22:404), Tsimplis & Thorpe (1989, Nature 342:893):
   rain injects turbulence into the top centimetres; the equivalent eddy
   viscosity reaches ν_E ≈ 0.3 cm²/s at 300 mm/h and damps waves shorter
   than ~25 cm within seconds ("rain calms the sea").  Linear in R (the
   turbulent kinetic energy flux is ∝ the momentum flux ∝ R·v, and v is
   nearly flat over 20–300 mm/h). */
export function rainEddyViscosity(rateMmH){
  return 0.3e-4 * Math.max(rateMmH, 0) / 300;              // m²/s
}

/* Steady-state amplitude factor of a wind-driven short wave of wavenumber
   k under rain: the wave's wind growth rate γ_w (Plant 1982, JGR 87:1961:
   γ = 0.04·(u★/c)²·ω = 0.04·u★²·k^1.5/√g) competes with the rain-induced
   viscous decay 2·ν_E·k².  A linear oscillator with source γ_w and sink
   2ν_E k² sits at amplitude ∝ 1/(1 + 2ν_E k²/γ_w).  u★ = U10·√C_D with
   C_D = 1.2e-3 (Large & Pond 1981 mid-range).  At 50 mm/h and 8 m/s:
   1 m waves ×0.98, 25 cm ×0.95, 10 cm ×0.93 — the < 25 cm band Tsimplis
   found most affected. */
export function rainDampingFactor(rateMmH, k, u10){
  const nu = rainEddyViscosity(rateMmH);
  if (nu <= 0) return 1;
  const ustar = Math.max(u10, 1) * Math.sqrt(1.2e-3);
  const gw = 0.04 * ustar * ustar * Math.pow(k, 1.5) / Math.sqrt(G);
  return 1 / (1 + 2 * nu * k * k / gw);
}

/* Phase of precipitation vs. surface air temperature.  Dai (2008, GRL
   35:L12802) fitted a logistic to 30 years of synoptic reports: the 50 %
   rain/snow point sits at +1.2 °C (over oceans ~1.9 °C because of the
   warmer marine boundary layer; we keep the global figure) and the
   transition is ~2 °C wide — snow is common at +2 °C, rain at 0 °C is
   rare but happens.  Returns the snow mass fraction 0..1. */
export function snowFraction(tempC){
  return 1 - 1 / (1 + Math.exp(-(tempC - 1.2) / 0.9));
}

/* WMO / Met Office intensity classes (rate in mm/h): drizzle < 0.5, light
   < 2.5, moderate < 10, heavy < 50, violent ≥ 50 (WMO No. 306 code table
   4677 groups; Met Office "Fact sheet 3: Water in the atmosphere"). */
export function rainClassOf(R){
  if (R < 0.05) return 'none';
  if (R < 0.5)  return 'drizzle';
  if (R < 2.5)  return 'light';
  if (R < 10)   return 'moderate';
  if (R < 50)   return 'heavy';
  return 'violent';
}

/* Beaufort number (WMO table lives in ocean/weather.js). */
export function beaufort(u10){ return beaufortRow(u10).n; }

/* One-call summary for the HUD / probes. */
export function precipSummary(rateMmH, tempC = 18){
  const snow = snowFraction(tempC);
  const beta = rainExtinction(rateMmH) * (1 - snow) + snowExtinction(rateMmH, 0.3) * snow;
  return {
    rate: rateMmH, rainClass: rainClassOf(rateMmH), snow,
    lambda: mpLambda(rateMmH), lwc: liquidWaterContent(rateMmH),
    fallSpeed: meanFallSpeed(rateMmH),
    fluxVisible: dropFlux(rateMmH, 0.8), fluxRing: dropFlux(rateMmH, 2.0),
    extinction: beta, visibilityM: visibility(beta),
    ringMSS: ringWaveMSS(rateMmH) * (1 - snow)
  };
}
